using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Forma3D;

internal sealed partial class Desktop
{
    // Local WebView2 integration test. No external debugging port or desktop capture.
    async Task VerifyDrops(CoreWebView2 core, string target, string[] groups)
    {
        var results=new List<object>();
        await core.ExecuteScriptAsync("""
            window.dropCount=0;
            window.addEventListener('drop',()=>window.dropCount++,true);
            """);
        for(int i=0;i<groups.Length;i++) {
            var paths=groups[i].Split('|').Select(p=>Path.GetFullPath(p)).ToArray();
            var oldKey=files?.Key;
            var x=JsonSerializer.Deserialize<int>(await core.ExecuteScriptAsync(i%2==0?"200":"innerWidth-75"));
            var y=232;
            var data=new {items=Array.Empty<object>(),files=paths,dragOperationsMask=1};
            foreach(string type in new[]{"dragEnter","dragOver","drop"}) {
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchDragEvent",
                    JsonSerializer.Serialize(new {type,x,y,data}));
            }
            const string readPreview="""
                    (()=>{
                        const text=id=>document.getElementById(id).textContent
                        return {count:window.dropCount,state:document.body.dataset.state,name:text('filename'),
                            type:text('type'),vertices:text('vertices'),faces:text('faces'),
                            triangles:text('triangles'),textures:text('textures'),
                            model:window.formaSleepState()?.url||'',notice:document.getElementById('notice').hidden?'':text('notice'),
                            overlay:!document.getElementById('drop').hidden}
                    })()
                    """;
            JsonElement result=default;
            for(int attempt=0;attempt<600;attempt++) {
                await Task.Delay(100);
                result=JsonSerializer.Deserialize<JsonElement>(await core.ExecuteScriptAsync(readPreview));
                if (result.GetProperty("count").GetInt32()<=i && attempt>25)
                    throw new IOException("No file drop arrived. "+result);
                string? state=result.GetProperty("state").GetString();
                if(result.GetProperty("count").GetInt32()>i && (state=="loaded" || state=="error")) break;
            }
            // Read the settled panel, not the first frame before external maps load.
            if(files?.Completion is Task completed) await completed;
            await Task.Delay(500);
            result=JsonSerializer.Deserialize<JsonElement>(await core.ExecuteScriptAsync(readPreview));
            results.Add(new {input=paths.Select(Path.GetFileName),result,caption=Text,
                freshKey=files!=null && files.Key!=oldKey,staged=staged!=null});
            File.WriteAllText(target,JsonSerializer.Serialize(results,new JsonSerializerOptions{WriteIndented=true}));
        }
        await core.ExecuteScriptAsync("document.getElementById('help').click()");
        for(int i=0;i<80;i++) {
            await Task.Delay(100);
            string info=await core.ExecuteScriptAsync("document.getElementById('default-count').textContent");
            if (!info.Contains("/ 63")) continue;
            var kept=await core.ExecuteScriptAsync("document.getElementById('default-excluded').textContent");
            foreach(var ext in new[]{".max",".ma",".mb",".blend",".ase",".mdc",".pcd"})
                if(!kept.Contains(ext)) throw new IOException("Missing original handler in help: "+ext);
            using var preview=File.Create(Path.ChangeExtension(target,"help.png"));
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,preview);
            return;
        }
        throw new IOException("Missing default-app status");
    }
}
