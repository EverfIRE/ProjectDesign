using Microsoft.Win32;
using System.Diagnostics;
using System.Text.Json;

namespace Forma3D;

// Only the interactive process can start adapters. The service accepts neither
// paths nor converter parameters. Maya can reuse its private batch session.
internal static class Converters
{
    static string? Override(string key)
    {
        var exe = Environment.GetEnvironmentVariable(key);
        if (string.IsNullOrWhiteSpace(exe)) return null;
        if (!Path.IsPathFullyQualified(exe) || !File.Exists(exe))
            throw new IOException($"请检查 {key} 的可执行文件路径。");
        return exe;
    }
    static string Blender()
    {
        var exe = Override("FORMA_BLENDER");
        if (exe != null) return exe;
        if (!OperatingSystem.IsWindows()) throw new IOException("当前平台暂不支持 Blender 转换。");
        foreach (var root in new[] { Registry.LocalMachine, Registry.CurrentUser }) {
            using var products = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall");
            if (products == null) continue;
            foreach (var product in products.GetSubKeyNames()) {
                using var entry = products.OpenSubKey(product);
                if (entry?.GetValue("DisplayName") is not string display || !display.StartsWith("Blender")) continue;
                if (entry.GetValue("InstallLocation") is string location &&
                    File.Exists(exe = Path.Combine(location, "blender.exe"))) return exe;
            }
        }
        throw new IOException("需要 Blender。可设置 FORMA_BLENDER 指向 blender.exe。");
    }
    static string Maya()
    {
        var exe = Override("FORMA_MAYAPY");
        if (exe != null) return exe;
        if (!OperatingSystem.IsWindows()) throw new IOException("当前平台暂不支持 Maya 转换。");
        using var maya = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Autodesk\Maya");
        foreach (var ver in maya?.GetSubKeyNames().OrderDescending() ?? Enumerable.Empty<string>()) {
            using var install = maya!.OpenSubKey(ver+@"\Setup\InstallPath");
            if (install?.GetValue("MAYA_INSTALL_LOCATION") is string dir &&
                File.Exists(exe = Path.Combine(dir,"bin","mayapy.exe"))) return exe;
        }
        throw new IOException("MA、MB 需要本机已授权的 Maya。可设置 FORMA_MAYAPY 指向 mayapy.exe。");
    }
    static IEnumerable<string> MacEngines()
    {
        const string shared = "/Users/Shared/Epic Games";
        if (Directory.Exists(shared)) {
            foreach (var build in Directory.EnumerateDirectories(shared,"UE_5.*")
                         .Select(dir => (dir, version: Version.TryParse(Path.GetFileName(dir)[3..],out var v) ? v : null))
                         .Where(b => b.version != null).OrderByDescending(b => b.version))
                yield return build.dir;
        }
        // Custom builds registered by UnrealVersionSelector, outside the asset tree.
        var ini = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            "Library","Application Support","Epic","UnrealEngine","Install.ini");
        if (!File.Exists(ini)) yield break;
        bool installations = false;
        foreach (var line in File.ReadLines(ini).Select(s => s.Trim())) {
            if (line.StartsWith('[')) installations = line.Equals("[Installations]",StringComparison.OrdinalIgnoreCase);
            else if (installations && line.Split('=',2) is [var id,var root] && Guid.TryParse(id,out _))
                yield return root.Trim();
        }
    }
    static string Unreal()
    {
        var exe = Override("FORMA_UNREAL_CMD");
        if (exe != null) return exe;
        if (OperatingSystem.IsMacOS())
            return MacEngines().Where(Path.IsPathFullyQualified)
                .Select(dir => Path.Combine(dir,"Engine","Binaries","Mac","UnrealEditor-Cmd"))
                .FirstOrDefault(File.Exists)
                ?? throw new IOException("UASSET 需要 Unreal Engine 5。请安装兼容的引擎，或设置 FORMA_UNREAL_CMD 指向 UnrealEditor-Cmd。");
        if (!OperatingSystem.IsWindows()) throw new IOException("当前平台暂不支持 Unreal 转换。");
        var paths = new List<string>();
        using var installed = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\EpicGames\Unreal Engine");
        foreach (var name in installed?.GetSubKeyNames() ?? []) {
            using var key = installed!.OpenSubKey(name);
            if (key?.GetValue("InstalledDirectory") is string dir) paths.Add(dir);
        }
        using var builds = Registry.CurrentUser.OpenSubKey(@"Software\Epic Games\Unreal Engine\Builds");
        foreach (var name in builds?.GetValueNames() ?? [])
            if (builds!.GetValue(name) is string dir) paths.Add(dir);
        var best = paths.Where(Path.IsPathFullyQualified)
            .Select(dir=>Path.Combine(dir,"Engine","Binaries","Win64","UnrealEditor-Cmd.exe"))
            .Where(File.Exists)
            .OrderByDescending(path=>FileVersionInfo.GetVersionInfo(path).FileMinorPart)
            .FirstOrDefault();
        return best ?? throw new IOException("UASSET 需要 Unreal Engine 5。可设置 FORMA_UNREAL_CMD 指向 UnrealEditor-Cmd.exe。");
    }

    internal static string Tool(string ext)=>ext switch {
        "blend" or "max" or "abc"=>Blender(),
        "ma" or "mb"=>Maya(),
        "uasset"=>Unreal(),
        _=>throw new IOException("未知的格式转换器。")
    };
    internal static readonly string[] Sidecars=[".uasset",".uexp",".ubulk",".uptnl",".m.ubulk",".o.ubulk",".upayload"];
    static async Task PrepareUnreal(ProcessStartInfo start,string src,string work,CancellationToken cancel)
    {
        var content = Directory.CreateDirectory(Path.Combine(work, "Content")).FullName;
        var config = Directory.CreateDirectory(Path.Combine(work, "Config")).FullName;
        // Never start the source project or enable plugins specified by the input.
        // Register engine-owned serialization versions *before* the registry scan.
        var project = Path.Combine(work,"FormaPreview.uproject");
        var plugins = new List<string>{"PythonScriptPlugin","SequencerScripting","Cascade","ACLPlugin",
            "RigLogic","Interchange","ChaosCloth","DeformerGraph","AnimationData","ControlRig"};
        if (OperatingSystem.IsMacOS()) plugins.Add("GLTFExporter");
        await using(var file=File.OpenRead(src)) {
            var header=new byte[Math.Min(file.Length,1024*1024)];
            await file.ReadExactlyAsync(header,cancel);
            if(header.AsSpan().StartsWith("version https://git-lfs.github.com/spec/"u8))
                throw new IOException("该文件是 Git LFS 指针。请先获取完整的 .uasset 文件。");
            if(header.Length<32 || BitConverter.ToUInt32(header)!=0x9E2A83C1)
                throw new IOException("文件缺少 Unreal 编辑器资源包头。请检查文件是否完整，或使用未烘焙的 .uasset。");
            foreach(var (module,plugin) in new[] {
                ("ChaosClothAsset","ChaosClothAsset"),("HairStrandsCore","HairStrands"),
                ("MLDeformer","MLDeformerFramework"),
                ("CustomizableObject","Mutable")
            }) {
                if(header.AsSpan().IndexOf(System.Text.Encoding.ASCII.GetBytes("/Script/"+module))>=0)
                    plugins.Add(plugin);
            }
        }
        await File.WriteAllTextAsync(project,JsonSerializer.Serialize(new {
            FileVersion=3, DisableEnginePluginsByDefault=true,
            Plugins=plugins.Select(name=>new {Name=name,Enabled=true,Optional=name!="PythonScriptPlugin"})
        }),cancel);
        await File.WriteAllTextAsync(Path.Combine(config,"DefaultEngine.ini"), """
          [DerivedDataCacheStores]
          FormaMemory=(Type=Memory)
          [DerivedDataCacheGraphs]
          FormaPreview=(FormaMemory)
          [FormaPreview]
          Root=(Type=Memory)
          """, cancel);
        // Packaging under a safe name also handles downloads renamed to include
        // spaces or dots. The object name is read from the package by Unreal.
        var name=Path.GetFileNameWithoutExtension(src);
        if(name.Length>100 || !name.All(c=>char.IsLetterOrDigit(c) || c=='_' || c=='-')) name="FormaAsset";
        var extensions=Sidecars;
        foreach (var extension in extensions) {
            string path = extension==".uasset" ? src : Path.ChangeExtension(src,extension);
            if (!File.Exists(path)) continue;
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("请直接打开本地 Unreal 资源及其配套文件，避免使用链接。");
            await using var input = File.OpenRead(path);
            await using var output = File.Create(Path.Combine(content,name+extension));
            await input.CopyToAsync(output,cancel);
        }
        // Keep the containing directory for assets moved together outside their
        // original /Game subfolder. Only follow explicitly named dependencies.
        var root=new DirectoryInfo(Path.GetDirectoryName(src)!);
        while(root!=null && !root.Name.Equals("Content",StringComparison.OrdinalIgnoreCase)) root=root.Parent;
        await File.WriteAllTextAsync(Path.Combine(work,"selection.json"),JsonSerializer.Serialize(new {
            package="/Game/"+name, content=root?.FullName, folder=Path.GetDirectoryName(src), extensions
        }),cancel);
        // The commandlet has a hard-coded output within its own project.
        var script = Path.Combine(work,"convert_ue.py");
        File.Copy(Path.Combine(AppContext.BaseDirectory,"ue_export.py"),script);
        foreach(var module in new[]{"ue_materials.py","ue_motion.py"})
            File.Copy(Path.Combine(AppContext.BaseDirectory,module),Path.Combine(work,module));
        start.ArgumentList.Add(project);
        if (OperatingSystem.IsMacOS())
            start.ArgumentList.Add("-abslog="+Path.Combine(work,"Saved","Logs","FormaPreview.log"));
        foreach (var arg in new[]{"-run=pythonscript","-script="+script,
            "-nullrhi","-unattended","-NoSplash","-NoSound","-nop4","-NoShaderCompile","-NoAssetRegistryCache",
            "-NoTrace","-NoTraceServer","-NoAutoLoadPlugins","-NoCrashDialog","-NoAnalytics","-DDC=FormaPreview","-DDC-ForceMemoryCache",
            "-DDC-NoDefaultGraph","-NoZenAutoLaunch","-NoLiveCoding","-NoSteam","-NoPythonAutoPipInstall",
            "-NoXGE","-NoRemoteControl","-CoreLimit="+Math.Clamp(Environment.ProcessorCount/2,4,12)}) start.ArgumentList.Add(arg);
    }

    internal static async Task Convert(string src,string ext,string dest,string tool,CancellationToken cancel)
    {
        var dir = Path.GetDirectoryName(dest)!;
        var start = new ProcessStartInfo { FileName=tool, UseShellExecute=false, CreateNoWindow=true, WorkingDirectory=dir };
        start.Environment["OMP_NUM_THREADS"]="4";
        start.Environment["PYTHONDONTWRITEBYTECODE"]="1";
        switch (ext) {
            case "max": case "blend": case "abc":
                foreach (var arg in new[]{"-b","--factory-startup","--disable-autoexec","--threads","4"})
                    start.ArgumentList.Add(arg);
                if(ext=="blend") {
                    var blenderVersion=FileVersionInfo.GetVersionInfo(tool);
                    if(blenderVersion.FileMajorPart==5 && blenderVersion.FileMinorPart is 3 or 4)
                        start.ArgumentList.Add("--disable-depsgraph-on-file-load");
                }
                foreach (var arg in new[]{
                    "--python-exit-code","1","-P",Path.Combine(AppContext.BaseDirectory,"convert.py"),"--",src,dest})
                    start.ArgumentList.Add(arg);
                break;
            case "ma": case "mb":
                await MayaSession.Export(start,src,dest,cancel);
                return;
            case "uasset":
                await PrepareUnreal(start,src,dir,cancel);
                // Keep the native launch protocol separate from the engine log.
                if (OperatingSystem.IsMacOS()) start.RedirectStandardOutput=true;
                break;
            default: throw new IOException("未知的格式转换器。");
        }
        cancel.ThrowIfCancellationRequested();
        using var process = Process.Start(start) ?? throw new IOException("无法启动转换程序。");
        if (start.RedirectStandardOutput) process.BeginOutputReadLine();
        try { process.PriorityClass=ProcessPriorityClass.BelowNormal; }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(TimeSpan.FromMinutes(4));
        try { await process.WaitForExitAsync(limit.Token); }
        catch (OperationCanceledException) {
            try { if (!process.HasExited) process.Kill(entireProcessTree:true); }
            catch (InvalidOperationException) { }
            await process.WaitForExitAsync();
            cancel.ThrowIfCancellationRequested();
            throw new IOException("格式转换超时，请检查模型大小和软件授权。");
        }
        cancel.ThrowIfCancellationRequested();
        // UE may report missing optional material dependencies as process errors.
        // Only accept a completed, explicitly confirmed export from this request.
        bool success=ext=="uasset" ? File.Exists(Path.Combine(dir,"exported.txt")) : process.ExitCode==0;
        if(ext=="uasset") dest=UnrealOutput(dir);
        if (!success || !File.Exists(dest) || new FileInfo(dest).Length < 64) {
            throw new IOException(ext switch {
                "max"=>"MAX 未能导入。请检查 Blender 5.2+、文件压缩方式和可编辑网格。",
                "uasset"=>UnrealFailure(dir),
                _=>"Blender 转换失败，请确认文件版本和可见网格。"
            });
        }
    }

    internal static string UnrealOutput(string dir)
    {
        foreach (var name in new[]{"model.motion","model.glb","model.fmesh"}) {
            var path=Path.Combine(dir,name);
            if(File.Exists(path)) return path;
        }
        return Path.Combine(dir,"model.fbx");
    }
    static string UnrealFailure(string dir) {
        var report=Path.Combine(dir,"problem.txt");
        var code=File.Exists(report)?File.ReadAllText(report):"";
        if(code.StartsWith("type:")) return $"所选资源类型为 {code[5..]}。请选择网格、骨架或动画序列。";
        if(code=="motion") return "动画中未找到可读取的骨骼轨道，请保留原工程的 Skeleton 和未烘焙动画数据。";
        if(code=="sequence") return "找不到关联的动画序列，请保留工程 Content 目录中的 AnimSequence。";
        if(code=="preview") return "骨架或物理资产没有可读取的预览网格。请在原工程 Content 内打开，或直接选择对应的 SkeletalMesh。";
        if(code=="redirect") return "这是 Unreal 重定向器，找不到目标网格。请打开移动后的网格文件。";
        if(code=="gltf") return "无法导出骨骼网格，请检查当前 Unreal Engine 是否安装并启用了 glTF Exporter 插件。";
        if(code=="export") return "Unreal 已加载网格，但未能导出预览。请检查 LOD 0 和网格源数据是否完整。";
        var log=Path.Combine(dir,"Saved","Logs","FormaPreview.log");
        if(File.Exists(log)) {
            bool unknown=false;
            foreach(var line in File.ReadLines(log)) {
                bool Has(string s)=>line.Contains(s,StringComparison.OrdinalIgnoreCase);
                if(Has("newer custom version") || Has("newer engine") || Has("newer version of the engine") || Has("package version is newer"))
                    return "该资源需要更新版本的 Unreal Engine。可用 FORMA_UNREAL_CMD 指定相容的引擎命令行程序。";
                if(Has("unknown custom version") || Has("custom version that is not present")) unknown=true;
                if(Has("cooked package") && (Has("cannot") || Has("unable") || Has("not supported")))
                    return "无法加载已烘焙的包。请选择工程 Content 下未烘焙的网格资源。";
            }
            if(unknown) return "Unreal 缺少该资源需要的插件版本。请使用带有相应插件的引擎，或从原工程导出 FBX。";
        }
        return code=="load" ? "Unreal 未能加载网格。请核对引擎版本、未烘焙源数据及同名 .uexp、.ubulk 文件。"
            : "Unreal 转换失败。请检查引擎版本、PythonScriptPlugin 和资源配套文件。";
    }
}
