using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Forma3D;

// One private pipe per desktop process. The child never listens on a public
// endpoint. A request owns the worker until the scene has been unloaded.
internal static class MayaSession
{
    static readonly SemaphoreSlim Gate=new(1);
    static Process? child;
    static DirectoryInfo? scratch;
    static int generation,uses;

    public static async Task Export(ProcessStartInfo start,string source,string dest,CancellationToken cancel)
    {
        await Gate.WaitAsync(cancel).ConfigureAwait(false);
        using var limit=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(TimeSpan.FromMinutes(4));
        try {
            cancel.ThrowIfCancellationRequested();
            if(child==null || child.HasExited || uses>=8 || child.StartInfo.FileName!=start.FileName) {
                await Stop().ConfigureAwait(false);
                scratch=Directory.CreateTempSubdirectory("Forma3D-Maya-");
                start.WorkingDirectory=scratch.FullName;
                start.RedirectStandardInput=true;
                start.StandardInputEncoding=new UTF8Encoding(false);
                start.Environment["MAYA_APP_DIR"]=scratch.FullName;
                start.Environment["MAYA_LOCATION"]=Path.GetDirectoryName(Path.GetDirectoryName(start.FileName))!;
                start.Environment["MAYA_SKIP_USERSETUP_PY"]="1";
                start.Environment["MAYA_DISABLE_CER"]="1";
                start.Environment["MAYA_DISABLE_CIP"]="1";
                start.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory,"maya_export.py"));
                start.ArgumentList.Add("--session");
                child=Process.Start(start) ?? throw new IOException("无法启动 Maya。");
                try { child.PriorityClass=ProcessPriorityClass.BelowNormal; }
                catch(Exception e) when(e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                uses=0;
            }
            uses++;
            var marker=Path.Combine(Path.GetDirectoryName(dest)!,"geometry.ready");
            await child.StandardInput.WriteLineAsync(JsonSerializer.Serialize(new[]{source,dest})).ConfigureAwait(false);
            await child.StandardInput.FlushAsync(limit.Token).ConfigureAwait(false);
            while(!File.Exists(marker)) {
                if(child.HasExited) throw new IOException("Maya 无法导出模型或骨架，请检查 Maya 版本、授权与 FBX 插件。");
                await Task.Delay(30,limit.Token).ConfigureAwait(false);
            }
            _=Expire(++generation);
        } catch(OperationCanceledException) {
            await Stop(abort:true).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            throw new IOException("Maya 转换超时，请检查文件和软件授权。");
        } catch {
            await Stop(abort:true).ConfigureAwait(false);
            throw;
        } finally { Gate.Release(); }
    }
    static async Task Expire(int id)
    {
        await Task.Delay(TimeSpan.FromSeconds(20)).ConfigureAwait(false);
        await Release(id).ConfigureAwait(false);
    }
    public static async Task Release(int? id=null)
    {
        await Gate.WaitAsync().ConfigureAwait(false);
        try { if(id==null || id==generation) await Stop().ConfigureAwait(false); }
        finally { Gate.Release(); }
    }
    static async Task Stop(bool abort=false)
    {
        using var proc=child;
        child=null;
        try {
            if(proc!=null && !proc.HasExited) {
                if(!abort) {
                    try { proc.StandardInput.Close(); } catch(IOException) { }
                    await Task.WhenAny(proc.WaitForExitAsync(),Task.Delay(2500)).ConfigureAwait(false);
                }
                if(!proc.HasExited) {
                    proc.Kill();
                    await proc.WaitForExitAsync().ConfigureAwait(false);
                }
            }
        } catch(Exception e) when(e is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        try { scratch?.Delete(recursive:true); }
        catch(Exception e) when(e is IOException or UnauthorizedAccessException) { }
        scratch=null;
    }
}
