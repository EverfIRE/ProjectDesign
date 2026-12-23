using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;

namespace Forma3D;

// Read only the editor package layouts understood by the direct viewer. Any
// mismatch leaves the normal Unreal commandlet responsible for the asset.
internal sealed class UnrealPackage
{
    public static void Require(bool condition)
    {
        if(!condition) throw new InvalidDataException("Unsupported Unreal source layout");
    }

    public readonly byte[] Header;
    public readonly Dictionary<string,string> Tags=new();
    public readonly string Path;
    public readonly int PackageNameOffset;
    public UnrealPackage(string path,string type)
    {
        Path=path;
        Require(!File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint));
        using var stream=File.OpenRead(path);
        Span<byte> summary=stackalloc byte[52];
        stream.ReadExactly(summary);
        int legacy=BitConverter.ToInt32(summary[4..]),version=BitConverter.ToInt32(summary[16..]);
        Require(BitConverter.ToUInt32(summary)==0x9E2A83C1 &&
            ((legacy==-9 && version is 1017 or 1018) || (legacy==-8 && version==1013 && type=="MaterialInstanceConstant")));
        // Older material instances put TotalHeaderSize after the custom versions.
        int versions=BitConverter.ToInt32(summary[(legacy==-9?48:24)..]);
        Require(versions is >=0 and <=4096);
        PackageNameOffset=(legacy==-9?52:32)+20*versions;
        int size=BitConverter.ToInt32(summary[44..]);
        if(legacy==-8) {
            stream.Position=PackageNameOffset-4;
            Span<byte> length=stackalloc byte[4];
            stream.ReadExactly(length);
            size=BitConverter.ToInt32(length);
            stream.Position=summary.Length;
        }
        Require(size is >52 and <=4194304 && size<=stream.Length && PackageNameOffset<size);
        Header=new byte[size];
        summary.CopyTo(Header);
        stream.ReadExactly(Header.AsSpan(summary.Length));
        var marker=Encoding.ASCII.GetBytes("/Script/Engine."+type+"\0");
        int start=Header.AsSpan().LastIndexOf(marker);
        Require(start>=4 && BitConverter.ToInt32(Header,start-4)==marker.Length);
        using var r=new BinaryReader(new MemoryStream(Header));
        r.BaseStream.Position=start+marker.Length;
        int count=r.ReadInt32();
        Require(count is >0 and <=2048);
        for(int i=0;i<count;i++) Tags.Add(Text(r),Text(r));
    }

    public static string Text(BinaryReader r)
    {
        int count=r.ReadInt32();
        if(count==0) return "";
        Require(count is >=-131072 and <=262144);
        var bytes=r.ReadBytes(count<0 ? -2*count : count);
        Require(bytes.Length==(count<0 ? -2*count : count) && bytes[^1]==0);
        return count<0 ? Encoding.Unicode.GetString(bytes,0,bytes.Length-2) :
            Encoding.Latin1.GetString(bytes,0,bytes.Length-1);
    }

    // The decoder is part of the installed UE toolchain. Never load a DLL
    // from an asset, its project directory or the process search path.
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    internal delegate long Decompress(ref byte input,long size,ref byte output,long length,
        int safe=1,int crc=0,int verbosity=0,nint window=0,long windowSize=0,
        nint callback=0,nint context=0,nint scratch=0,long scratchSize=0,int phase=3);

    public static string Library(string unreal) => System.IO.Path.GetFullPath(System.IO.Path.Combine(
        System.IO.Path.GetDirectoryName(unreal)!,@"..\DotNET\UnrealBuildTool\runtimes\win-x64\native\oo2core.dll"));

    // Version 2 package trailer, one local payload, FCompressedBuffer (Oodle).
    // Decode independent blocks on demand. Large attributes such as edge data,
    // tangents and unused UV sets never need to be resident in memory.
    internal sealed class Payload : Stream
    {
        readonly byte[] data;
        readonly int[] offsets;
        readonly Decompress decode;
        readonly CancellationToken cancel;
        readonly int blockSize;
        readonly byte[] scratch;
        int cached=-1;
        public override long Length {get;}
        public override long Position {get;set;}
        public Payload(UnrealPackage package,Decompress decode,CancellationToken cancel)
        {
            this.decode=decode;
            this.cancel=cancel;
            using var stream=File.OpenRead(package.Path);
            using var r=new BinaryReader(stream);
            stream.Position=stream.Length-20;
            Require(r.ReadUInt64()==0x29bfca045138de76);
            long total=r.ReadInt64();
            Require(r.ReadUInt32()==0x9E2A83C1 && total>=161 && total<=stream.Length-package.Header.Length &&
                total<=384*1024*1024);
            stream.Position=stream.Length-total;
            Require(r.ReadUInt64()==0xd1c43b2e80a5f697 && r.ReadInt32()==2 && r.ReadInt32()==77);
            long packed=total-97;
            Require(r.ReadInt64()==packed && r.ReadInt32()==1);
            var id=r.ReadBytes(20);
            Require(r.ReadInt64()==0 && r.ReadInt64()==packed);
            Length=r.ReadInt64();
            Require(Length>0 && Length<=1536L*1024*1024 && r.ReadUInt32()==0 && r.ReadByte()==0);
            data=GC.AllocateUninitializedArray<byte>((int)packed);
            for(int i=0;i<data.Length;i+=1048576) {
                cancel.ThrowIfCancellationRequested();
                stream.ReadExactly(data.AsSpan(i,Math.Min(1048576,data.Length-i)));
            }
            uint Word(int offset)=>BinaryPrimitives.ReadUInt32BigEndian(data.AsSpan(offset));
            Require(Word(0)==0xb7756362 && data[8]==3 && data[11] is >=16 and <=22 &&
                BinaryPrimitives.ReadInt64BigEndian(data.AsSpan(16))==Length &&
                BinaryPrimitives.ReadInt64BigEndian(data.AsSpan(24))==packed &&
                data.AsSpan(32,20).SequenceEqual(id));
            blockSize=1<<data[11];
            int blocks=(int)((Length+blockSize-1)/blockSize);
            Require(blocks==Word(12) && packed>=64+4*blocks);
            uint crc=uint.MaxValue;
            foreach(byte b in data.AsSpan(8,56+4*blocks)) {
                crc^=b;
                for(int bit=0;bit<8;bit++) crc=(crc>>1)^((crc&1)!=0?0xedb88320u:0);
            }
            Require(~crc==Word(4));
            offsets=new int[blocks+1];
            offsets[0]=64+4*blocks;
            for(int i=0;i<blocks;i++) {
                int size=(int)Word(64+4*i);
                Require(size>0 && size<=Math.Min(blockSize,Length-(long)i*blockSize));
                offsets[i+1]=checked(offsets[i]+size);
            }
            Require(offsets[^1]==packed);
            scratch=new byte[blockSize];
        }

        void Block(int index,Span<byte> destination)
        {
            cancel.ThrowIfCancellationRequested();
            int p=offsets[index],size=offsets[index+1]-p;
            if(size==destination.Length) data.AsSpan(p,size).CopyTo(destination);
            else Require(decode(ref data[p],size,ref destination[0],destination.Length)==destination.Length);
        }

        public override int Read(Span<byte> target)
        {
            Require(Position>=0 && Position<=Length);
            int n=(int)Math.Min(target.Length,Length-Position);
            target=target[..n];
            while(!target.IsEmpty) {
                int index=(int)Position/blockSize,skip=(int)Position%blockSize;
                int size=(int)Math.Min(blockSize,Length-(long)index*blockSize);
                int take=Math.Min(target.Length,size-skip);
                if(take==size) Block(index,target[..size]);
                else {
                    if(index!=cached) {
                        Block(index,scratch.AsSpan(0,size));
                        cached=index;
                    }
                    scratch.AsSpan(skip,take).CopyTo(target);
                }
                target=target[take..];
                Position+=take;
            }
            return n;
        }
        public override int Read(byte[] buffer,int offset,int count)=>Read(buffer.AsSpan(offset,count));
        public override bool CanRead=>true;
        public override bool CanSeek=>true;
        public override bool CanWrite=>false;
        public override long Seek(long offset,SeekOrigin origin)=>Position=checked(offset+
            (origin==SeekOrigin.Begin?0:origin==SeekOrigin.Current?Position:Length));
        public override void Flush() {}
        public override void SetLength(long value)=>throw new NotSupportedException();
        public override void Write(byte[] buffer,int offset,int count)=>throw new NotSupportedException();
    }
}
