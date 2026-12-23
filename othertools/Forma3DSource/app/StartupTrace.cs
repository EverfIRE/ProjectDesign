using System.Diagnostics;
using System.Text.Json;

namespace Forma3D;

// --measure writes timing and geometry counters only. No desktop capture or model data.
internal sealed class StartupTrace
{
    long started = Stopwatch.GetTimestamp();
    double entryMs = (DateTime.Now - Process.GetCurrentProcess().StartTime).TotalMilliseconds;
    readonly Dictionary<string,double> stages = new();
    readonly string target;
    public StartupTrace(string path) { target=path; Mark("entry"); }
    public void Mark(string name) =>
        stages[name]=Math.Round(entryMs+Stopwatch.GetElapsedTime(started).TotalMilliseconds,2);

    public void Restart() {
        stages.Clear();
        started=Stopwatch.GetTimestamp();
        entryMs=0;
    }
    public void Finish(string payload,bool warm)
    {
        Mark("frame");
        var page=JsonSerializer.Deserialize<JsonElement>(payload);
        File.WriteAllText(warm?target+".warm":target, JsonSerializer.Serialize(new {stages,page}));
    }
    public const string Script = """
        window.formaTimings={}
        window.formaMark=key=>window.formaTimings[key]=Math.round(performance.now()*100)/100
        window.formaMeasure=(viewer,stats)=>{
          viewer.frameReady=()=>{
            // Fence the draw with one pixel of readback, never retained. The next
            // animation tick also accounts for the browser's presentation cadence.
            const gl=viewer.renderer.getContext()
            const paintedTextures=stats.textures
            gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4))
            formaMark('gpu')
            requestAnimationFrame(()=>{
              formaMark('nextFrame')
              const {vertices,faces,triangles,renderVertices,skinned,materials,textures,bones}=stats
              let activeShapes=0,targets=0
              viewer.asset.object.traverse(o=>{
                activeShapes+=o.geometry?.morphAttributes?.position?.length||0
                targets+=o.morphTargetInfluences?.length||0
              })
              chrome.webview.postMessage('measured:'+JSON.stringify({times:formaTimings,
                vertices,faces,triangles,renderVertices,skinned,materials,textures,paintedTextures,bones:bones.length,activeShapes,targets,
                dimensions:viewer.dimensions.toArray(),clips:viewer.asset.animations.length,
                nanite:viewer.asset.unreal?.nanite,
                cached:document.getElementById('engine').textContent.includes('已用缓存'),
                width:gl.drawingBufferWidth,height:gl.drawingBufferHeight}))
            })
          }
        }
        """;
}
