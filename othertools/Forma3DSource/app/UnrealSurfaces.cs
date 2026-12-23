using System.Numerics;
using System.Runtime.InteropServices;
using static Forma3D.UnrealPackage;

namespace Forma3D;

// Only follow local /Game references from the mesh and its material instance
// imports. Unsupported graphs, source formats and packages go through UE.
internal sealed class UnrealSurfaces
{
    readonly string content;
    readonly List<UnrealPackage> textures=[];
    readonly Dictionary<string,int> textureIndices=new(StringComparer.OrdinalIgnoreCase);
    public readonly List<string> Inputs=[];
    public readonly List<object> Slots=[];
    public readonly string[] SlotNames;
    public UnrealSurfaces(string source,UnrealPackage package)
    {
        var dir=new FileInfo(source).Directory;
        while(dir!=null && !dir.Name.Equals("Content",StringComparison.OrdinalIgnoreCase)) dir=dir.Parent;
        content=dir?.FullName??throw new InvalidDataException();
        var slots=package.Tags["StaticMaterials"].Split('>',StringSplitOptions.RemoveEmptyEntries);
        Require(slots.Length is >0 and <=32 && slots.Length==int.Parse(package.Tags["Materials"]));
        SlotNames=new string[slots.Length];
        for(int i=0;i<slots.Length;i++) {
            int split=slots[i].IndexOf(",'",StringComparison.Ordinal);
            Require(split>0 && slots[i].EndsWith('\''));
            SlotNames[i]=slots[i][..split];
            string reference=slots[i][(split+2)..^1];
            int dot=reference.LastIndexOf('.');
            Require(dot>0);
            var material=Open(reference[..dot],"MaterialInstanceConstant");
            Slots.Add(ReadSlot(SlotNames[i],reference[(dot+1)..],material));
        }
    }

    UnrealPackage Open(string package,string type)
    {
        Require(package.StartsWith("/Game/",StringComparison.Ordinal) && package.Length<1024);
        string path=content;
        foreach(var part in package[6..].Split('/')) {
            Require(part.Length is >0 and <256 && part.All(c=>char.IsLetterOrDigit(c) || c is '_' or '-'));
            Require(!File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint));
            path=System.IO.Path.Combine(path,part);
        }
        path+=".uasset";
        Inputs.Add(path);
        return new UnrealPackage(path,type);
    }

    object ReadSlot(string slot,string name,UnrealPackage material)
    {
        // UE5 tagged MaterialParameterInfo followed by a typed ParameterValue.
        // Use the import table to resolve object references, never guess a
        // texture by directory order or by a similar filename.
        var h=material.Header;
        using var r=new BinaryReader(new MemoryStream(h));
        r.BaseStream.Position=material.PackageNameOffset;
        Text(r);
        r.ReadUInt32();
        int count=r.ReadInt32(),offset=r.ReadInt32();
        Require(count is >0 and <=8192);
        r.BaseStream.Position+=8;
        Text(r);
        r.BaseStream.Position+=16;
        int imports=r.ReadInt32(),table=r.ReadInt32();
        Require(imports is >0 and <=8192 && table>=0 && table<=h.Length-imports*40);
        r.BaseStream.Position=offset;
        var names=new string[count];
        for(int i=0;i<count;i++) { names[i]=Text(r);r.ReadUInt32(); }
        Require(new FileInfo(material.Path).Length<=4194304);
        byte[] b=File.ReadAllBytes(material.Path);
        int Int(int p)=>BitConverter.ToInt32(b,p);
        string Name(int p) {
            int id=Int(p);
            return (uint)id<count && Int(p+4)==0?names[id]:"";
        }
        int Import(int index) {
            Require(index<0 && index>=-imports);
            return table+(-index-1)*40;
        }
        Dictionary<string,string> maps=[];
        float[] tint=[1,1,1];
        float? roughness=null,metalness=null;
        bool srgb=true;
        string? alphaMode=null;
        float alphaCutoff=.3333f;
        int references=0;
        for(int p=h.Length;p<=b.Length-57;p++) {
            if(b[p+1]!=0 || b[p+2]!=0 || b[p+3]!=0) continue;
            string tag=Name(p);
            if(tag=="BlendMode" && Name(p+8)=="ByteProperty" && Name(p+20)=="EBlendMode") {
                alphaMode=Name(p+49) switch {
                    "BLEND_Masked"=>"mask","BLEND_Opaque"=>"opaque","BLEND_Translucent"=>"blend",
                    _=>throw new InvalidDataException()
                };
            }
            if(tag=="OpacityMaskClipValue" && Name(p+8)=="FloatProperty")
                alphaCutoff=BitConverter.ToSingle(b,p+25);
            if(tag!="ParameterInfo" || Name(p+8)!="StructProperty" || Name(p+20)!="MaterialParameterInfo") continue;
            int info=p+49,value=checked(info+Int(p+44));
            Require(value>info && value<=b.Length-29 && Name(info)=="Name" && Name(info+8)=="NameProperty");
            if(Name(value)=="bOverride") continue; // static switch, no texture reference
            Require(Name(value)=="ParameterValue");
            string key=Name(info+25).Replace("_","").ToLowerInvariant();
            switch(Name(value+8)) {
                case "StructProperty" when Name(value+20)=="LinearColor":
                    if(key is "basecolortint" or "basecolor" or "albedotint" or "colortint" or "tint")
                        for(int i=0;i<3;i++) tint[i]=BitConverter.ToSingle(b,value+49+i*4);
                    break;
                case "FloatProperty":
                    if(key=="roughness") roughness=BitConverter.ToSingle(b,value+25);
                    if(key is "metallic" or "metalness") metalness=BitConverter.ToSingle(b,value+25);
                    break;
                case "ObjectProperty":
                    references++;
                    int item=Import(Int(value+25)),outer=Import(Int(item+16));
                    Require(Name(item+8)=="Texture2D" && Name(outer+8)=="Package");
                    string? channel=key switch {
                        "basecolortex" or "basecolor" or "albedo" or "diffuse" or "basecolortexture"=>"map",
                        "normaltex" or "normal" or "normalmap" or "normaltexture"=>"normalMap",
                        "rmotex" or "rmohtex" or "rsotex"=>null, // not bound by the FBX preview either
                        _ when Name(item+20).EndsWith("_N",StringComparison.OrdinalIgnoreCase)=>"normalMap",
                        _ when Name(item+20).EndsWith("_BC",StringComparison.OrdinalIgnoreCase)=>"map",
                        "position and index texture" or "x-vector and x-extent texture"=>null,
                        _=>throw new InvalidDataException()
                    };
                    if(channel==null) break;
                    string path=Name(outer+20);
                    if(!textureIndices.TryGetValue(path,out int index)) {
                        index=textures.Count;
                        Require(index<16);
                        textures.Add(Open(path,"Texture2D"));
                        textureIndices.Add(path,index);
                    }
                    maps.Add(channel,$"surface_{index:D3}.rgba");
                    if(channel=="map") srgb=textures[index].Tags["SRGB"]=="True";
                    break;
            }
        }
        int expected=Enumerable.Range(0,imports).Count(i=>Name(table+40*i+8)=="Texture2D");
        Require(expected==references && maps.ContainsKey("map") && tint.All(float.IsFinite) &&
            alphaCutoff is >=0 and <=1 && (roughness==null || float.IsFinite(roughness.Value)) &&
            (metalness==null || float.IsFinite(metalness.Value)));
        // A directly masked instance with no separate opacity map uses BaseColor A.
        if(alphaMode=="mask") maps["alphaMap"]=maps["map"];
        return new {slot,name,maps,tint,srgb,roughness,metalness,alphaMode,alphaCutoff,alphaChannel="a"};
    }

    public object WriteImages(Stream output,Decompress decode,CancellationToken cancel)
    {
        var results=new Image[textures.Count];
        Parallel.For(0,results.Length,new ParallelOptions {MaxDegreeOfParallelism=3,CancellationToken=cancel},i=>
            results[i]=ReadImage(textures[i],decode,cancel));
        foreach(var image in results) output.Write(image.Pixels);
        return results.Select(i=>new {width=i.Width,height=i.Height}).ToArray();
    }
    record Image(int Width,int Height,byte[] Pixels);

    static Image ReadImage(UnrealPackage texture,Decompress decode,CancellationToken cancel)
    {
        var tags=texture.Tags;
        Require(tags["SourceFormat"]=="TSF BGRA8" && tags["SourceCompression"]=="UE Delta" &&
            texture.Header.AsSpan().IndexOf("bFlipGreenChannel"u8)<0);
        string[] dimensions=tags["Dimensions"].Split('x');
        int w=int.Parse(dimensions[0]),h=int.Parse(dimensions[1]),limit=int.Parse(tags["MaxTextureSize"]);
        Require(w is >=32 and <=8192 && h is >=32 and <=8192 && BitOperations.IsPow2(w) && BitOperations.IsPow2(h));
        using var stream=new Payload(texture,decode,cancel);
        Require(stream.Length==4*w*h);
        // BGRA8 UE Delta resets the predictor at the top of each strip.
        // Power-of-two widths give equal strips of at most 4096 bytes.
        int strip=Math.Min(1024,w);
        int cuts=Math.Max(1,strip*h/32768);
        int rows=h/cuts,scale=1;
        limit=limit>0?Math.Min(2048,limit):2048;
        while(Math.Max(w,h)/scale>limit) scale*=2;
        Require(scale<=16 && scale<=rows && scale<=w);
        int width=w/scale,height=h/scale;
        byte[] pixels=GC.AllocateUninitializedArray<byte>(4*width*height);
        byte[] block=GC.AllocateUninitializedArray<byte>(4*w*rows);
        for(int y=0;y<h;y+=rows) {
            cancel.ThrowIfCancellationRequested();
            stream.ReadExactly(block);
            var vectors=MemoryMarshal.Cast<byte,Vector<byte>>(block);
            int stride=w*4/Vector<byte>.Count;
            for(int i=stride;i<vectors.Length;i++) vectors[i]+=vectors[i-stride];
            Reduce(MemoryMarshal.Cast<byte,uint>(block),w,rows,scale,pixels.AsSpan(y/scale*width*4));
        }
        return new Image(width,height,pixels);
    }

    // Box filter BGRA into RGBA. Each 16-bit lane holds at most 256 samples.
    static void Reduce(ReadOnlySpan<uint> src,int width,int height,int scale,Span<byte> pixels)
    {
        int shift=BitOperations.Log2((uint)(scale*scale)),dest=0;
        for(int y=0;y<height;y+=scale) {
            for(int x=0;x<width;x+=scale) {
                ulong sum=0;
                for(int j=0;j<scale;j++) {
                    int pos=(y+j)*width+x;
                    for(int k=0;k<scale;k++) {
                        ulong c=src[pos+k];
                        sum+=(c&0x00ff00ff)|((c&0xff00ff00)<<24);
                    }
                }
                sum>>=shift;
                pixels[dest++]=(byte)(sum>>16);
                pixels[dest++]=(byte)(sum>>32);
                pixels[dest++]=(byte)sum;
                pixels[dest++]=(byte)(sum>>48);
            }
        }
    }
}
