using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Forma3D;

// Opt-in regression harness. None of these probes run during ordinary previews.
internal sealed partial class Desktop
{
    static Task<string> WatchFrames(CoreWebView2 core) => core.AddScriptToExecuteOnDocumentCreatedAsync("""
        window.testStats={frames:0,draws:0,requests:0}
        const raf=window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame=fn=>raf(t=>{testStats.frames++;fn(t)})
        for(const op of ['drawArrays','drawElements','drawElementsInstanced','drawArraysInstanced']) {
          const gl=WebGL2RenderingContext.prototype
          const orig=gl[op]
          gl[op]=function(...args){testStats.draws++;return orig.apply(this,args)}
        }
        const request=window.fetch
        window.fetch=function(...args){testStats.requests++;return request.apply(this,args)}
        """);

    async Task VerifyIdle(CoreWebView2 core, string output)
    {
        var rows=new List<object>();
        var totals=new List<int>();
        var states=new List<string>();
        bool frozen=false, stillSuspended=false;
        async Task Sample(string phase,int ms)
        {
            await Task.Delay(450);
            bool asleep=core.IsSuspended;
            async Task<JsonElement> Read() => JsonSerializer.Deserialize<JsonElement>(await core.ExecuteScriptAsync("""
              ({...testStats,activity:document.body.dataset.activity,t:+document.querySelector('#time').value})
              """));
            var start=asleep ? default : await Read();
            var ids=core.Environment.GetProcessInfos().Select(i=>i.ProcessId).Append(Environment.ProcessId).Distinct().ToArray();
            (double cpu,double rss) Snapshot() {
                double cpu=0,rss=0;
                foreach(int id in ids) {
                    try {
                        using var proc=Process.GetProcessById(id);
                        cpu+=proc.TotalProcessorTime.TotalMilliseconds;
                        rss+=proc.WorkingSet64;
                    } catch (ArgumentException) { }
                    catch (InvalidOperationException) { }
                }
                return (cpu,rss/1048576);
            }
            var before=Snapshot();
            var timer=Stopwatch.StartNew();
            await Task.Delay(ms);
            var after=Snapshot();
            timer.Stop();
            var finish=asleep ? default : await Read();
            int Difference(string name) => asleep ? -1 :
                finish.GetProperty(name).GetInt32()-start.GetProperty(name).GetInt32();
            var frames=Difference("frames");
            var draws=Difference("draws");
            var requests=Difference("requests");
            string activity=asleep?"suspended":finish.GetProperty("activity").GetString()!;
            if(phase=="deactivated" && !asleep) frozen=frames==0 && draws==0 && requests==0 &&
                start.GetProperty("t").GetDouble()==finish.GetProperty("t").GetDouble();
            if(phase=="minimized") stillSuspended=asleep && core.IsSuspended;
            states.Add(activity);
            totals.Add(draws);
            rows.Add(new {phase,activity,frames,draws,requests,asleep,stillSuspended=core.IsSuspended,
                from=asleep?null:(double?)start.GetProperty("t").GetDouble(),
                to=asleep?null:(double?)finish.GetProperty("t").GetDouble(),
                elapsedMs=timer.ElapsedMilliseconds,cpuMs=Math.Round(after.cpu-before.cpu,1),
                totalWorkingSetMiB=Math.Round(after.rss,1),processes=ids.Length});
        }
        OnActivated(EventArgs.Empty);
        await core.ExecuteScriptAsync("document.getElementById('bones-tab').click();document.querySelector('.joint-text').click()");
        await Sample("static",1700);
        await core.ExecuteScriptAsync("document.querySelector('#play').click();document.querySelector('#auto').click()");
        await Sample("playing + orbit",1300);
        OnDeactivate(EventArgs.Empty);
        await Sample("deactivated",5300);
        WindowState=FormWindowState.Minimized;
        await Sample("minimized",3600);
        WindowState=FormWindowState.Normal;
        OnActivated(EventArgs.Empty);
        await Sample("restored",1100);
        // A second minimize crosses the real 20s renderer-release threshold.
        await core.ExecuteScriptAsync("""
          for(const id of ['play','auto','rig','projection','grid','measure','wire','mannequin']) document.getElementById(id).click()
          document.querySelector('#rx').value=17
          document.querySelector('#rx').dispatchEvent(new Event('change'))
          document.querySelector('#roughness').value=.27
          document.querySelector('#roughness').dispatchEvent(new Event('input'))
          document.querySelector('#time').value=1.2
          document.querySelector('#time').dispatchEvent(new Event('input'))
          """);
        var pids=core.Environment.GetProcessInfos().Select(i=>i.ProcessId).ToArray();
        WindowState=FormWindowState.Minimized;
        await Task.Delay(23600);
        bool evicted=released;
        var remaining=pids.Where(id=> {
            try { using var p=Process.GetProcessById(id); return !p.HasExited; }
            catch(ArgumentException) { return false; }
        }).ToArray();
        using var me=Process.GetCurrentProcess();
        var t0=me.TotalProcessorTime;
        var clock=Stopwatch.StartNew();
        await Task.Delay(4200);
        me.Refresh();
        rows.Add(new {phase="long minimize",evicted,remaining,elapsedMs=clock.ElapsedMilliseconds,
            cpuMs=(me.TotalProcessorTime-t0).TotalMilliseconds,totalWorkingSetMiB=Math.Round(me.WorkingSet64/1048576d,1)});
        WindowState=FormWindowState.Normal;
        OnActivated(EventArgs.Empty);
        for(var i=0;i<300;i++) {
            await Task.Delay(100);
            if(initialized && await web.CoreWebView2.ExecuteScriptAsync("document.body?.dataset.state")=="\"loaded\"") break;
        }
        core=web.CoreWebView2;
        await Task.Delay(400);
        var restored=JsonSerializer.Deserialize<JsonElement>(await core.ExecuteScriptAsync("window.formaSleepState()"));
        rows.Add(new {phase="rehydrated",restored});
        File.WriteAllText(output,JsonSerializer.Serialize(rows,new JsonSerializerOptions{WriteIndented=true}));
        if(totals[0]!=0 || totals[1]<=0 || !frozen || !stillSuspended || states[2]!="sleep" ||
           states[3]!="suspended" || totals[4]<=0 || !evicted || !restored.GetProperty("rig").GetBoolean() ||
           !restored.GetProperty("ortho").GetBoolean() || restored.GetProperty("grid").GetBoolean() ||
           !restored.GetProperty("measure").GetBoolean() || !restored.GetProperty("wire").GetBoolean() ||
           !restored.GetProperty("mannequin").GetBoolean() || !restored.GetProperty("tree").GetProperty("active").GetBoolean() ||
           restored.GetProperty("tree").GetProperty("id").GetInt32()!=0 ||
           restored.GetProperty("angles")[0].GetString()!="17" ||
           Math.Abs(restored.GetProperty("material").GetProperty("roughness").GetDouble()-.27)>.001 ||
           Math.Abs(restored.GetProperty("time").GetDouble()-1.2)>.005)
            throw new InvalidOperationException("Idle regressions, see "+output);
    }
}
