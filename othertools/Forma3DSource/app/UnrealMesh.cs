using System.Numerics;
using System.Runtime.InteropServices;
using System.Text.Json;
using static Forma3D.UnrealPackage;

namespace Forma3D;

internal static class UnrealMesh
{
    internal static bool TryWrite(string source,string tool,string directory,CancellationToken cancel)
    {
        try {
            var package=new UnrealPackage(source,"StaticMesh");
            var tags=package.Tags;
            if(tags.GetValueOrDefault("NaniteEnabled")!="True" || tags.GetValueOrDefault("HasHiResMesh")!="False" ||
                Converters.Sidecars.Skip(1).Any(ext=>File.Exists(System.IO.Path.ChangeExtension(source,ext)))) return false;
            int triangles=int.Parse(tags["NaniteTriangles"]),fallbackTriangles=int.Parse(tags["Triangles"]);
            Require(triangles is >0 and <=6000000 && fallbackTriangles>=0);
            string library=Library(tool);
            if(!File.Exists(library)) return false;
            nint handle=NativeLibrary.Load(library,typeof(UnrealMesh).Assembly,
                DllImportSearchPath.System32|DllImportSearchPath.UseDllDirectoryForDependencies);
            try {
                var decode=Marshal.GetDelegateForFunctionPointer<Decompress>(NativeLibrary.GetExport(handle,"OodleLZ_Decompress"));
                var surfaces=new UnrealSurfaces(source,package);
                string temp=System.IO.Path.Combine(directory,"building.tmp");
                using(var output=File.Create(temp)) {
                    var geometry=WriteGeometry(package,decode,triangles,surfaces.SlotNames,output,cancel);
                    var images=surfaces.WriteImages(output,decode,cancel);
                    Require(output.Length<=256L*1024*1024);
                    var preview=new {mesh="",slots=surfaces.Slots,nanite=new {triangles,fallbackTriangles},geometry,images};
                    File.WriteAllText(System.IO.Path.Combine(directory,"preview.json"),JsonSerializer.Serialize(preview));
                    File.WriteAllText(System.IO.Path.Combine(directory,"inputs.json"),JsonSerializer.Serialize(surfaces.Inputs));
                }
                File.Move(temp,System.IO.Path.Combine(directory,"model.fmesh"));
                return true;
            } finally { NativeLibrary.Free(handle); }
        } catch(Exception ex) when(Unsupported(ex)) {
            cancel.ThrowIfCancellationRequested();
            System.Diagnostics.Debug.WriteLine(ex);
            return false;
        }
    }

    static bool Unsupported(Exception ex)=>ex is IOException or InvalidDataException or ArgumentException or
        KeyNotFoundException or OverflowException or FormatException or DllNotFoundException or
        EntryPointNotFoundException or BadImageFormatException or UnauthorizedAccessException ||
        ex is AggregateException errors && errors.InnerExceptions.All(Unsupported);

    readonly record struct Vertex(Vector3 Position,Vector3 Normal,Vector2 UV);
    readonly record struct Attribute(long Offset,int Count,int Type,int Extent);

    // Dense MeshDescription element arrays. Keep the location of each first
    // channel and seek over channels that are irrelevant to surface preview.
    static Dictionary<(string,string),Attribute> ReadLayout(Payload stream,string[] slots,int[] slotIds,bool nameCount)
    {
        using var r=new BinaryReader(stream,System.Text.Encoding.UTF8,true);
        var layout=new Dictionary<(string,string),Attribute>();
        int parts=r.ReadInt32();
        Require(parts is >=5 and <=16);
        bool matched=false;
        for(int p=0;p<parts;p++) {
            var part=Text(r);
            int sets=r.ReadInt32();
            Require(sets is >=0 and <=16 && (part=="UVs" || sets==1));
            for(int set=0;set<sets;set++) {
                int count=r.ReadInt32();
                Require(count is >=0 and <=18000000);
                stream.Position+=((count+31)/32)*4;
                Require(r.ReadInt32()==0 && r.ReadInt32()==count); // no holes
                int attributes=r.ReadInt32();
                Require(attributes is >=0 and <=64);
                for(int a=0;a<attributes;a++) {
                    string name=Text(r).TrimEnd();
                    int type=r.ReadInt32(),extent=r.ReadInt32();
                    Require(r.ReadInt32()==count && extent is >0 and <=16);
                    int channels=r.ReadInt32();
                    Require(channels is >=0 and <=16);
                    if(type==6) {
                        Require(part=="PolygonGroups" && name=="ImportedMaterialSlotName" && extent==1 &&
                            channels==1 && count==slots.Length && r.ReadInt32()==1 && r.ReadInt32()==count);
                        if(nameCount) Require(r.ReadInt32()==count);
                        // Polygon group order can differ from the StaticMaterials array.
                        for(int i=0;i<count;i++) {
                            slotIds[i]=Array.IndexOf(slots,Text(r));
                            Require(slotIds[i]>=0);
                        }
                        Require(slotIds.Distinct().Count()==count);
                        Text(r); // default name
                        matched=true;
                    } else {
                        int size=type switch {0=>16,1=>12,2=>8,3 or 4=>4,5=>1,_=>throw new InvalidDataException()};
                        for(int c=0;c<channels;c++) {
                            Require(r.ReadInt32()==extent && r.ReadInt32()==size && r.ReadInt32()==count*extent);
                            if(c==0 && set==0) layout.Add((part,name),new(stream.Position,count,type,extent));
                            stream.Position+=(long)count*extent*size;
                        }
                        stream.Position+=Math.Max(4,size); // default value
                    }
                    r.ReadInt32(); // attribute flags
                }
            }
        }
        Require(matched && stream.Position==stream.Length);
        return layout;
    }

    static object WriteGeometry(UnrealPackage package,Decompress decode,int triangles,string[] slots,
        Stream output,CancellationToken cancel)
    {
        using var stream=new Payload(package,decode,cancel);
        var slotIds=new int[slots.Length];
        var layout=ReadLayout(stream,slots,slotIds,BitConverter.ToInt32(package.Header,16)>=1018);
        T[] Read<T>(string part,string name,int type,int count,int extent=1) where T:unmanaged
        {
            var a=layout[(part,name)];
            Require(a.Type==type && a.Extent==extent && a.Count==count);
            stream.Position=a.Offset;
            var data=GC.AllocateUninitializedArray<T>(count*extent);
            stream.ReadExactly(MemoryMarshal.AsBytes(data.AsSpan()));
            return data;
        }
        int vertices=layout[("Vertices","Position")].Count;
        int faces=layout[("Polygons","PolygonGroupIndex")].Count;
        Require(faces>0 && faces<=triangles);
        int instances=layout[("VertexInstances","VertexIndex")].Count;
        Require(vertices>0 && vertices<=instances && instances<=triangles*3 && instances<=10000000);
        var positions=Read<Vector3>("Vertices","Position",1,vertices);
        var points=Read<int>("VertexInstances","VertexIndex",4,instances);
        var uv=Read<Vector2>("VertexInstances","TextureCoordinate",2,instances);
        var normals=Read<Vector3>("VertexInstances","Normal",1,instances);
        var indices=Read<int>("Triangles","VertexInstanceIndex",4,triangles,3);
        var material=Read<int>("Triangles","PolygonGroupIndex",4,triangles);
        var counts=new int[slots.Length];
        for(int i=0;i<material.Length;i++) {
            int id=material[i];
            Require((uint)id<counts.Length);
            material[i]=slotIds[id];
            counts[material[i]]+=3;
        }
        int[] cursor=new int[counts.Length];
        for(int i=1;i<cursor.Length;i++) cursor[i]=cursor[i-1]+counts[i-1];

        // Preserve control points, normal splits and UV seams. A short linked
        // list per point avoids hashing millions of mostly identical corners.
        var head=new int[vertices];
        var next=GC.AllocateUninitializedArray<int>(instances);
        var buffer=GC.AllocateUninitializedArray<Vertex>(instances);
        int used=0;
        for(int i=0;i<instances;i++) {
            if((i&65535)==0) cancel.ThrowIfCancellationRequested();
            int point=points[i];
            Require((uint)point<vertices);
            var n=normals[i];
            var tex=uv[i];
            int link=head[point],left=16;
            while(link!=0) {
                ref readonly var v=ref buffer[link-1];
                if(v.Normal==n && v.UV==tex) break;
                link=--left>0 ? next[link-1] : 0;
            }
            if(link==0) {
                var pos=positions[point];
                Require(float.IsFinite(pos.LengthSquared()) && n.LengthSquared() is >0.01f and <4f &&
                    float.IsFinite(tex.LengthSquared()));
                buffer[used]=new(pos,n,tex);
                next[used]=head[point];
                link=head[point]=++used;
            }
            points[i]=link-1;
        }
        // Match Unreal's FBX export convention without an FBX intermediate.
        for(int i=0;i<used;i++) {
            var (p,n,t)=buffer[i];
            buffer[i]=new(new(p.X,-p.Y,p.Z),new(n.X,-n.Y,n.Z),new(t.X,1-t.Y));
        }
        var grouped=GC.AllocateUninitializedArray<int>(indices.Length);
        for(int i=0;i<triangles;i++) {
            int dest=cursor[material[i]];
            for(int k=0;k<3;k++) {
                int index=indices[3*i+k];
                Require((uint)index<instances);
                grouped[dest+k]=points[index];
            }
            cursor[material[i]]+=3;
        }
        Require(used*32L+grouped.Length*4L<=256*1024*1024);
        output.Write(MemoryMarshal.AsBytes(buffer.AsSpan(0,used)));
        output.Write(MemoryMarshal.AsBytes(grouped.AsSpan()));
        return new {vertices,faces,renderVertices=used,counts};
    }
}
