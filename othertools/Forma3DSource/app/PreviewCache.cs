using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Forma3D;

// Immutable local snapshots. A live reader holds the manifest open without
// delete sharing so trimming never removes texture files from under WebView.
internal sealed class PreviewCache
{
    const long MaxBytes=1536L*1024*1024;
    const int MaxEntries=96;
    const string Index="index.json";
    static readonly string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Forma3D","PreviewCache","v1");
    static readonly Regex OwnedFolder=new(@"\A[A-F0-9]{64}-[a-f0-9]{32}\z");
    static readonly Regex Product=new(@"\A(model\.(fbx|glb|motion|fmesh)|preview\.json|exported\.txt|surface_[0-9]+\.png|clip_[0-9]+\.(fbx|glb|motion))\z");
    record Stamp(string Path,long Size,long Modified,long Created);
    record Manifest(Stamp[] Inputs,Dictionary<string,long> Files);
    readonly string prefix,source;
    readonly Stamp initial;
    readonly long start=DateTime.UtcNow.Ticks;

    static Stamp Inspect(string path)
    {
        if(!Path.IsPathFullyQualified(path)||path.StartsWith(@"\\")||path.StartsWith("//")) throw new IOException();
        path=Path.GetFullPath(path);
        FileAttributes flags;
        try { flags=File.GetAttributes(path); }
        catch(Exception ex) when(ex is FileNotFoundException or DirectoryNotFoundException) {return new(path,-1,0,0);}
        if(flags.HasFlag(FileAttributes.ReparsePoint)) throw new IOException();
        FileSystemInfo file=flags.HasFlag(FileAttributes.Directory)?new DirectoryInfo(path):new FileInfo(path);
        return new(path,file is FileInfo f ? f.Length : -2,file.LastWriteTimeUtc.Ticks,file.CreationTimeUtc.Ticks);
    }
    PreviewCache(string path,string tool,bool direct)
    {
        source=path;
        initial=Inspect(path);
        string[] scripts=Path.GetExtension(path).ToLowerInvariant() switch {
            ".uasset"=>["ue_export.py","ue_materials.py","ue_motion.py"],
            ".ma" or ".mb"=>["maya_export.py"],
            _=>["convert.py"]
        };
        var adapters=scripts.Select(name=>Inspect(Path.Combine(AppContext.BaseDirectory,name)));
        var key=JsonSerializer.Serialize(new {path,tool=Inspect(tool),adapters,
            decoder=direct?Inspect(UnrealPackage.Library(tool)):null,
            version=typeof(PreviewCache).Assembly.GetName().Version});
        prefix=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))+"-";
    }
    public static PreviewCache? Create(string path,string tool,bool direct)
    {
        try { return new(path,tool,direct); }
        catch(Exception ex) when(Unavailable(ex)) { return null; }
    }
    static bool Unavailable(Exception e)=> e is IOException or UnauthorizedAccessException or JsonException
        or ArgumentException or NotSupportedException or System.Security.SecurityException;
    static IEnumerable<DirectoryInfo> Entries(string prefix="")
    {
        var root=new DirectoryInfo(Root);
        if(!root.Exists || root.Attributes.HasFlag(FileAttributes.ReparsePoint)) yield break;
        foreach(var d in root.EnumerateDirectories(prefix+"*"))
            if(OwnedFolder.IsMatch(d.Name) && !d.Attributes.HasFlag(FileAttributes.ReparsePoint)) yield return d;
    }
    public FileStream? Open(out string? folder)
    {
        folder=null;
        try {
            foreach(var dir in Entries(prefix).OrderByDescending(d=>d.CreationTimeUtc)) {
                FileStream? lease=null;
                try {
                    var path=Path.Combine(dir.FullName,Index);
                    if(Inspect(path).Size is <=0 or >16777216) continue;
                    lease=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite);
                    var m=JsonSerializer.Deserialize<Manifest>(lease);
                    if(m?.Inputs is not {Length:>0} || m.Files==null || m.Inputs[0]!=initial ||
                       m.Inputs.Any(i=>i==null || Inspect(i.Path)!=i)) continue;
                    if(!m.Files.Any(p=>p.Key.StartsWith("model.") && p.Value>=64) ||
                       m.Files.Any(p=>!Product.IsMatch(p.Key)||p.Value<0||Inspect(Path.Combine(dir.FullName,p.Key)).Size!=p.Value))
                        continue;
                    File.SetLastWriteTimeUtc(path,DateTime.UtcNow);
                    folder=dir.FullName;
                    var result=lease;
                    lease=null;
                    return result;
                } catch(Exception ex) when(Unavailable(ex)) { }
                finally {lease?.Dispose();}
            }
        } catch(Exception ex) when(Unavailable(ex)) { }
        return null;
    }
    public async Task Publish(string work,CancellationToken cancel)
    {
        DirectoryInfo? pending=null;
        try {
            var evidence=Path.Combine(work,"inputs.json");
            if(!File.Exists(evidence) || new FileInfo(evidence).Length>16777216) return;
            var dependencies=JsonSerializer.Deserialize<string[]>(await File.ReadAllTextAsync(evidence,cancel));
            if(dependencies==null || dependencies.Length>50000) return;
            IEnumerable<string> paths=dependencies;
            if(Path.GetExtension(source).Equals(".uasset",StringComparison.OrdinalIgnoreCase))
                paths=paths.Concat(Converters.Sidecars.Skip(1).Select(ext=>Path.ChangeExtension(source,ext)!));
            var inputs=paths.Prepend(source).Select(Inspect)
                .DistinctBy(i=>i.Path,StringComparer.OrdinalIgnoreCase).ToArray();
            if(initial!=inputs[0] || inputs.Skip(1).Any(i=>i.Modified>start || i.Created>start)) return;
            var files=new DirectoryInfo(work).EnumerateFiles().Where(f=>Product.IsMatch(f.Name)).ToArray();
            if(!files.Any(f=>f.Name.StartsWith("model.") && f.Length>=64) || files.Sum(f=>f.Length)>MaxBytes ||
                files.Any(f=>f.Attributes.HasFlag(FileAttributes.ReparsePoint))) return;
            if(Directory.CreateDirectory(Root).Attributes.HasFlag(FileAttributes.ReparsePoint)) return;
            pending=Directory.CreateDirectory(Path.Combine(Root,prefix+Guid.NewGuid().ToString("N")));
            foreach(var file in files) {
                cancel.ThrowIfCancellationRequested();
                await using var from=file.OpenRead();
                await using var to=new FileStream(Path.Combine(pending.FullName,file.Name),FileMode.CreateNew,FileAccess.Write,FileShare.None,131072,true);
                await from.CopyToAsync(to,131072,cancel);
            }
            if(inputs.Any(i=>Inspect(i.Path)!=i)) return;
            var manifest=new Manifest(inputs,files.ToDictionary(f=>f.Name,f=>f.Length));
            var temp=Path.Combine(pending.FullName,"pending.json");
            await File.WriteAllTextAsync(temp,JsonSerializer.Serialize(manifest),cancel);
            File.Move(temp,Path.Combine(pending.FullName,Index));
            pending=null;
            Trim(false);
        } catch(Exception e) when(Unavailable(e)||e is OperationCanceledException) { }
        finally { if(pending!=null) Remove(pending); }
    }
    static bool Remove(DirectoryInfo dir)
    {
        try {
            if(!OwnedFolder.IsMatch(dir.Name)||dir.Parent?.FullName!=Root||dir.Attributes.HasFlag(FileAttributes.ReparsePoint))return false;
            // Deleting the manifest first fails safely while any other window is using it.
            File.Delete(Path.Combine(dir.FullName,Index));
            foreach(var f in dir.EnumerateFiles())
                if((Product.IsMatch(f.Name)||f.Name=="pending.json") && !f.Attributes.HasFlag(FileAttributes.ReparsePoint)) f.Delete();
            dir.Delete(false);
            return true;
        } catch(Exception e) when(Unavailable(e)) {return false;}
    }
    public static int Trim(bool clear)
    {
        int kept=0,removed=0;
        long bytes=0;
        var seen=new HashSet<string>();
        try {
            foreach(var d in Entries().OrderByDescending(d=>File.GetLastWriteTimeUtc(Path.Combine(d.FullName,Index)))) {
                var meta=new FileInfo(Path.Combine(d.FullName,Index));
                if(!meta.Exists && DateTime.UtcNow-d.CreationTimeUtc<TimeSpan.FromHours(1)) continue;
                var size=d.EnumerateFiles().Sum(f=>f.Length);
                if(clear || !meta.Exists || !seen.Add(d.Name[..64]) || kept>=MaxEntries || bytes+size>MaxBytes){
                    if(Remove(d)) removed++;
                    continue;
                }
                kept++;bytes+=size;
            }
        } catch(Exception e) when(Unavailable(e)) { }
        return removed;
    }
}
