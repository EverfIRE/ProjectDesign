using Microsoft.Web.WebView2.Core;

namespace Forma3D;

internal sealed partial class Desktop
{
    // Hidden, opt-in desktop integration test. Only capture this WebView.
    async Task VerifyTools(CoreWebView2 core,string path)
    {
        async Task Run(string code) => await core.ExecuteScriptAsync(code);
        async Task Check(string condition) {
            var result=await core.ExecuteScriptAsync(condition);
            if(result!="true") throw new InvalidOperationException("Preview test failed: "+condition+" = "+result);
        }
        async Task Save(string tag) {
            await Task.Delay(400);
            using var stream=File.Create(Path.ChangeExtension(path,tag+".png"));
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,stream);
        }
        await Run("""
            window.el=id=>document.getElementById(id)
            window.seek=t=>{
                el('time').value=t*Number(el('time').max)
                el('time').dispatchEvent(new Event('input'))
            }
            if(!el('animation').hidden) seek(.22)
            """);
        await Check("getComputedStyle(document.querySelector('header')).webkitAppRegion==='drag' && getComputedStyle(el('open')).webkitAppRegion==='no-drag'");
        await Run("el('maximize').click()");
        await Task.Delay(450);
        if(WindowState!=FormWindowState.Maximized) throw new InvalidOperationException("Cannot maximize");
        await Run("el('maximize').click()");
        await Task.Delay(450);
        if(WindowState!=FormWindowState.Normal) throw new InvalidOperationException("Cannot restore");
        await Check("el('notice').hidden");
        if(await core.ExecuteScriptAsync("!el('inspector-tabs').hidden")=="true") {
            await Run("""
              el('bones-tab').click()
              window.boneQuery=q=>{
                el('bone-search').value=q
                el('bone-search').dispatchEvent(new Event('input'))
              }
              const firstMatch=[...document.querySelectorAll('.joint-text')].find(n=>/pelvis|hip|elbow/i.test(n.textContent))
              const picked=firstMatch || document.querySelectorAll('.joint-text')[1] || document.querySelector('.joint-text')
              window.pickedName=picked.textContent
              picked.click()
              """);
            await Save("tree");
            await Check("el('bone-name').textContent===pickedName && !el('bone-details').hidden && !el('bone-pin').hidden");
            await Run("boneQuery(pickedName.toUpperCase())");
            await Check("document.querySelector('.joint mark')!==null");
            await Save("query");
            await Run("el('bone-clear').click();el('collapse-all').click()");
            await Check("Array.from(document.querySelectorAll('.joint')).every(n=>n.getAttribute('aria-level')==='1')");
            await Run("el('expand-all').click();el('info-tab').click()");
            await Task.Delay(100);
            await Check("el('bone-pin').hidden");
        }
        await Run("el('measure').click()");
        await Save("ruler");
        await Check("el('ruler').width>300 && !el('ruler').hidden && el('ruler').getContext('2d').getImageData(0,0,el('ruler').width,el('ruler').height).data.some(n=>n)");
        await Run("el('wire').click()");
        await Save("mesh");
        await Check("el('wire').getAttribute('aria-pressed')==='true' && document.querySelector('#modes .active').dataset.mode==='pbr'");
        await Run("el('wire').click();el('measure').click()");
        if(await core.ExecuteScriptAsync("!el('rig-controls').hidden")=="true") {
            await Run("""
                if(el('clip').options.length>1) {
                    el('clip').selectedIndex=1
                    el('clip').dispatchEvent(new Event('change'))
                }
                if(!el('animation').hidden) seek(.47)
                if(el('mannequin').getAttribute('aria-pressed')==='false') el('mannequin').click()
                """);
            await Save("body");
            await Run("el('mannequin').click(); if(el('rig').getAttribute('aria-pressed')==='false') el('rig').click()");
            await Save("bones");
            await Check("el('rig').getAttribute('aria-pressed')==='true'");
        }
        await File.WriteAllTextAsync(path+".json",await core.ExecuteScriptAsync("({state:formaSleepState(),text:document.body.innerText})"));
    }
}
