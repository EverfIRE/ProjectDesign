#if WINDOWS
using Microsoft.Web.WebView2.Core;
#endif
using System.Text.Json;

namespace Forma3D;

internal sealed class ModelFiles : IDisposable
{
    private static readonly HashSet<string> Resources = new(StringComparer.OrdinalIgnoreCase) {
        ".mtl",".bin",".buffer",".png",".jpg",".jpeg",".bmp",".gif",".webp",".avif",".ktx2",
        ".dds",".tga",".hdr",".exr",".tif",".tiff",".basis",".drc",".texture",".usd",".usdc",".usda"
    };
    public readonly string Source;
    readonly long sourceSize;
    readonly DateTime sourceTime;
    public readonly string Key = Guid.NewGuid().ToString("N");
    public string Main { get; private set; }
    public string Ext => Path.GetExtension(Main).TrimStart('.').ToLowerInvariant();
    public string OriginalExt => Path.GetExtension(Source).TrimStart('.').ToLowerInvariant();
    public static bool RequiresConversion(string path)=>ConverterFor(Path.GetExtension(path).TrimStart('.').ToLowerInvariant())!=null;
    public string? Converter => OriginalExt=="uasset" && previewMesh is {Length:>0} ?
        "Unreal Engine · 预览网格 "+previewMesh : ConverterFor(OriginalExt);
    static string? ConverterFor(string ext)=>ext switch {
        "blend" or "abc" => "Blender", "max" => "BlenderMax", "mb" or "ma" => "Maya",
        "uasset" => "Unreal Engine", _ => null
    };
    string? previewMesh;
    JsonElement? unreal;
    DirectoryInfo? work;
    FileStream? lease;
    public Task Completion {get;private set;}=Task.CompletedTask;
#if WINDOWS
    CoreWebView2SharedBuffer? transfer;
#endif
    Basis? basis = null;
    public ModelFiles(string path)
    {
        Source = Main = Path.GetFullPath(path);
        var file = new FileInfo(Source);
        if (!file.Exists) throw new FileNotFoundException("文件不存在或已移动。");
        sourceSize=file.Length;
        sourceTime=file.LastWriteTimeUtc;
#if !WINDOWS
        if (sourceSize==0) throw new IOException("空文件无法预览。");
#endif
    }
    public bool CanReopen() {
        // Converted output is privately owned until the next selection.
        var file=new FileInfo(Main);
        return file.Exists && (Converter!=null || (file.Length==sourceSize && file.LastWriteTimeUtc==sourceTime));
    }
    // UE editor thumbnails store width, signed height and byte count
    // immediately before the compressed image. Never decode model data here.
    public static string? Thumbnail(string path)
    {
        try {
            using var file=File.OpenRead(path);
            var data=new byte[Math.Min(file.Length,2097152)];
            file.ReadExactly(data);
            for(int i=12;i<data.Length-8;i++) {
                bool jpg=data[i]==255 && data[i+1]==216 && data[i+2]==255;
                if(!jpg && !(data[i]==137 && data.AsSpan(i+1,3).SequenceEqual("PNG"u8))) continue;
                int w=BitConverter.ToInt32(data,i-12),h=BitConverter.ToInt32(data,i-8),n=BitConverter.ToInt32(data,i-4);
                if(w is <16 or >1024 || h is <-1024 or >1024 || Math.Abs(h)<16 || n is <64 or >524288 || i+n>data.Length) continue;
                if(jpg && (data[i+n-2]!=255 || data[i+n-1]!=217)) continue;
                return "data:image/"+(jpg?"jpeg":"png")+";base64,"+System.Convert.ToBase64String(data,i,n);
            }
        } catch(Exception e) when(e is IOException or UnauthorizedAccessException) { }
        return null;
    }
    public object Describe(int request=0,int openId=0) => new { kind = "file", name = Path.GetFileName(Source), request,openId,
        ext = Ext, sourceExt = OriginalExt, converter = Converter,
        size = sourceSize, url = "/model/" + Key + "/", basis, unreal, cached=lease!=null };

#if WINDOWS
    // Populate the WebView's shared memory in parallel with window creation.
    // Bound peak memory. The existing streaming URL remains valid on every path.
    public async Task Prepare(CoreWebView2Environment env, CancellationToken token)
    {
        if(Ext is not ("fbx" or "glb" or "gltf" or "vrm" or "obj" or "stl" or "ply" or "fmesh")) return;
        try {
            using var input=new FileStream(Main,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete,
                65536,FileOptions.Asynchronous|FileOptions.SequentialScan);
            long size=input.Length;
            if(size<=0 || size>256L*1024*1024) return;
            transfer=env.CreateSharedBuffer((ulong)size);
            using var target=transfer.OpenStream();
            var head=new byte[(int)Math.Min(size,Probe.Limit)];
            await input.ReadExactlyAsync(head,token);
            target.Write(head);
            var inspect=Ext=="fmesh"?null:Task.Run(()=>Probe.Inspect(Ext,head),token);
            await input.CopyToAsync(target,262144,token);
            if(input.Position!=size) throw new IOException("文件已更改");
            if(inspect!=null) basis=await inspect;
        } catch(OperationCanceledException) { throw; }
        catch(Exception) { ReleaseTransfer(); } // Older runtimes can use /model/<key>/main.
    }
    public bool TrySend(CoreWebView2 core,int request,int openId)
    {
        if(transfer==null) return false;
        try {
            core.PostSharedBufferToScript(transfer,CoreWebView2SharedBufferAccess.ReadOnly,
                JsonSerializer.Serialize(Describe(request,openId),JsonSerializerOptions.Web));
            return true;
        } catch(Exception) { return false; }
        finally { ReleaseTransfer(); }
    }
    void ReleaseTransfer() { transfer?.Dispose(); transfer=null; basis=null; }
#endif

    public async Task<string> ResolveAsync(string relative)
    {
        if (relative == "main") return Main;
        // Secondary animation-only files belong exclusively to the scratch project.
        if (OriginalExt=="uasset" && (work!=null||lease!=null) &&
            System.Text.RegularExpressions.Regex.IsMatch(relative, @"\Aclip_[0-9]+\.(fbx|glb|motion)\z")) {
            var clip=Path.Combine(Path.GetDirectoryName(Main)!,relative);
            if(!File.GetAttributes(clip).HasFlag(FileAttributes.ReparsePoint)) return clip;
            throw new IOException();
        }
        if (!relative.StartsWith("res/", StringComparison.Ordinal)) throw new IOException();
        var rel = Uri.UnescapeDataString(relative[4..]).Replace('\\','/');
        if(OriginalExt=="uasset") {
            if(!System.Text.RegularExpressions.Regex.IsMatch(rel,@"\Asurface_[0-9]+\.png\z")) throw new IOException();
            var path=Path.Combine(Path.GetDirectoryName(Main)!,rel);
            while(!Completion.IsCompleted && !File.Exists(path))
                await Task.WhenAny(Completion,Task.Delay(80));
        }
        if (!Resources.Contains(Path.GetExtension(rel))) throw new IOException();
        var parts = rel.Split('/');
        foreach (var part in parts) {
            if (part is "" or "." or ".." || part.EndsWith('.') || part.EndsWith(' ') ||
                part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) throw new IOException();
        }
        string? Find(params string[] segments) {
            var path = Path.GetDirectoryName(Main)!;
            try {
                foreach (var part in segments) {
                    path = Path.Combine(path, part);
                    if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new IOException();
                }
                return path;
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { return null; }
        }
        var match = Find(parts);
        if (match!=null) return match;
        // A repackaged FBX often retains the exporter's old paths. Check
        // only local, known locations with the same reparse-point checks.
        if (Ext=="fbx" || (!OperatingSystem.IsWindows() && OriginalExt!="uasset")) {
            var leaf=parts[^1];
            if (parts.Length>1 && Find(leaf) is string flat) return flat;
            foreach (var dir in new[]{Path.GetFileNameWithoutExtension(Main)+".fbm","Textures","Maps"})
                if (Find(dir,leaf) is string candidate) return candidate;
        }
        throw new FileNotFoundException();
    }

    public async Task ConvertAsync(CancellationToken cancel,bool refresh)
    {
        var tool=Converters.Tool(OriginalExt);
        bool direct=OperatingSystem.IsWindows() && OriginalExt=="uasset" && Environment.GetEnvironmentVariable("FORMA_UNREAL_DIRECT")!="0";
        var cache=PreviewCache.Create(Source,tool,direct);
        string? folder=null;
        if(!refresh && cache!=null) lease=cache.Open(out folder);
        if(folder==null) {
            work=Directory.CreateTempSubdirectory("Forma3D-");
            folder=work.FullName;
        }
        var output = Path.Combine(folder, OriginalExt is "ma" or "mb" or "uasset" ? "model.fbx" : "model.glb");
        if(lease==null && direct && UnrealMesh.TryWrite(Source,tool,folder,cancel)) {
            if(cache!=null) Completion=cache.Publish(folder,cancel);
        } else if(lease==null) {
#if WINDOWS
            var ready=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            using var watcher=new FileSystemWatcher(folder,"geometry.ready") { NotifyFilter=NotifyFilters.FileName };
            watcher.Created+=(_,_)=>ready.TrySetResult();
            watcher.EnableRaisingEvents=true;
            Completion=Finish(output,tool,cache,cancel);
            await Task.WhenAny(Completion,ready.Task).WaitAsync(cancel);
            if(Completion.IsCompleted) await Completion;
#else
            Completion=Finish(output,tool,cache,cancel);
            await Completion;
#endif
        }
        cancel.ThrowIfCancellationRequested();
        if(OriginalExt=="uasset") {
            var details=Path.Combine(folder,"preview.json");
            unreal=JsonSerializer.Deserialize<JsonElement>(await File.ReadAllTextAsync(details,cancel));
            previewMesh=unreal.Value.GetProperty("mesh").GetString();
            output=Converters.UnrealOutput(folder);
        }
        Main = output;
    }
    async Task Finish(string output,string tool,PreviewCache? cache,CancellationToken cancel)
    {
        await Converters.Convert(Source, OriginalExt, output, tool, cancel);
        if(cache!=null) await cache.Publish(Path.GetDirectoryName(output)!,cancel);
    }

    public void Dispose()
    {
#if WINDOWS
        ReleaseTransfer();
#endif
        lease?.Dispose();
        if(work==null) return;
        if(!Completion.IsCompleted) { _=Completion.ContinueWith(_=>Clean(),TaskScheduler.Default); return; }
        Clean();
    }
    void Clean()
    {
        // work is the exclusively owned DirectoryInfo from CreateTempSubdirectory.
        // No user source or project directory is ever assigned to it.
        try { work?.Delete(recursive:true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
