import { defaultUrl } from "../../../luojian-mcp/src/profiles.mjs";

/** Self-contained local UI: no remote scripts, fonts, accounts, or telemetry. */
export function settingsHtml(nonce: string, initialScope: "default" | "project" | "session" = "default"): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Keeper 设置</title>
<style nonce="${nonce}">:root{font-family:system-ui,sans-serif;color:#e5eaf2;background:#111722;color-scheme:dark}body{max-width:640px;margin:8vh auto;padding:24px}main{background:#1b2433;border:1px solid #39465d;border-radius:18px;padding:30px}h1{font-size:28px;margin-top:0}p{line-height:1.7;color:#b8c4d6}label{display:block;font-weight:650;margin:24px 0 10px}input[type=checkbox]{width:22px;height:22px;vertical-align:middle;margin-right:12px;accent-color:#80b8ff}input[type=number]{width:100px;padding:10px;border:1px solid #68778f;border-radius:6px;font-size:17px}button{margin:18px 10px 0 0;padding:12px 16px;border-radius:7px;border:1px solid #8298b5;font:inherit;cursor:pointer}button[type=submit]{background:#9ac5ff;color:#11213a}button:disabled{opacity:.5;cursor:wait}:focus-visible{outline:3px solid #ffc85c;outline-offset:4px}#status{min-height:3em;white-space:pre-wrap}#current{border-top:1px solid #39465d;padding-top:18px;font-size:14px}.error{color:#ffadad!important}*{box-sizing:border-box}body{max-width:730px;margin:4vh auto;padding:16px}main{padding:clamp(16px,4vw,32px)}
fieldset{min-width:0;margin:0;padding:0;border:0}h2{margin:0;font-size:20px}p{font-size:14px;overflow-wrap:anywhere;margin:8px 0 12px}
label{margin:16px 0 8px;font-size:15px}input[type=checkbox]{width:19px;height:19px;margin-left:0}
select,input:not([type=checkbox]){font:inherit;max-width:100%;border:1px solid #52647d;border-radius:8px;padding:10px;background:#131c2a;color:inherit}
select,input[type=text]{width:100%}button{margin:14px 8px 0 0;font-weight:600}button:disabled{opacity:.5;cursor:default}
#effective{padding:14px 16px;border-radius:10px;background:#122d36;border:1px solid #24505d;color:#ade9df;white-space:pre-wrap}
#settings{border-top:1px solid #39465d;padding-top:24px;margin-top:20px}#current{margin-bottom:0}
[role=status]{min-height:1.5em!important;margin-top:12px;color:#a3d3ff}#path{font-family:ui-monospace,monospace}
#target-fields{display:grid;grid-template-columns:minmax(0,2fr) minmax(120px,1fr);gap:12px}
[hidden]{display:none!important}@media(max-width:560px){#target-fields{display:block}body{margin:0}button{font-size:14px;padding:10px}}
</style></head>
<body><main><h1>Keeper 设置</h1>
<section id="connection" hidden>
<h2>络简连接与后台同步</h2>
<p id="effective"></p>
<form id="profiles"><fieldset id="profile-fields" disabled>
<label for="scope">设置范围</label>
<select id="scope"><option value="default">本机默认</option><option value="project">当前 Codex 项目</option><option value="session">仅当前会话</option></select>
<p id="path"></p>
<p>会话设置优先于项目设置。未单独配置的选项沿用上一级，保存后下次调用生效。</p>
<label for="hook">后台同步 Hook</label>
<select id="hook"><option value="">沿用上一级</option><option value="on">开启</option><option value="off">关闭</option></select>
<p>默认开启。首次使用时请在 Codex 中检查并信任插件 Hook。以编辑身份加入工程后，未绑定的目录会自动建立研发记录。关闭可暂停同步，保留已有绑定和待发记录。</p>
<label><input id="override" type="checkbox">单独指定络简连接</label>
<button type="button" id="use-local">使用本机络简</button>
<div id="target-fields" hidden>
<div><label for="url">服务器根地址</label><input id="url" type="text" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="${defaultUrl}"></div>
<div><label for="project-id">工程编号（可选）</label><input id="project-id" type="text" maxlength="64" autocomplete="off" spellcheck="false" placeholder="留空后手动选择"></div>
</div>
<p id="inherited"></p>
<p>切换连接后，请重新核对并加入工程。每个独立连接分别保留绑定。请勿在此填写密码或令牌。</p>
<button type="submit">保存此范围</button><button type="button" id="inherit">恢复继承</button>
</fieldset></form>
<p id="profile-status" role="status" aria-live="polite"></p>
</section>
<form id="settings"><h2>本机更新策略</h2>
<p>应用于本机所有项目。保存后从下一次操作起生效。</p>
<fieldset id="fields" disabled><label><input id="easy" type="checkbox" role="switch">Easy 模式</label>
<p>默认关闭。普通进展可在两种模式下静默同步。开启 Easy 后，本人的决策、实际验收和更正也会自动记录，本地知识包更新可跳过人工确认。敏感内容和修改他人记录仍需复核。自动校验和宿主权限始终有效。</p>
<label for="limit">单次更新合计上限（MiB）</label><input id="limit" type="number" min="1" max="64" step="1" required value="8" aria-describedby="range"><p id="range">1–64 的整数。按本次全部待写入文件的最终 UTF-8 内容计量。</p><p id="single">普通模式：单文件上限 2 MiB。</p><button type="submit">保存设置</button><button type="button" id="reset">恢复默认值</button></fieldset></form>
<p id="current">正在读取当前生效设置…</p><p id="status" role="status" aria-live="polite"></p></main>
<script nonce="${nonce}">"use strict";
const easy=document.getElementById('easy'),limit=document.getElementById('limit'),fields=document.getElementById('fields'),status=document.getElementById('status'),current=document.getElementById('current');
const fragment=location.hash.slice(1),key='keeper-settings-session';
let token=fragment||sessionStorage.getItem(key)||'';
if(fragment){sessionStorage.setItem(key,fragment);history.replaceState(null,'',location.pathname);}
let revision='',saved=null;
function note(message,error=false){status.textContent=message;status.className=error?'error':'';}
function explain(){document.getElementById('single').textContent=easy.checked?'Easy 模式：无独立单文件上限，受本次合计上限约束。':'普通模式：单文件上限 2 MiB。';}
function changed(){explain();note(saved&&(easy.checked!==saved.easyMode||Number(limit.value)!==saved.maxUpdateMiB)?'有未保存的更改。':'当前设置已保存。');}
function display(value){revision=value.revision;saved=value;easy.checked=value.easyMode;limit.value=String(value.maxUpdateMiB);current.textContent='当前生效：'+(value.easyMode?'Easy 模式':'普通模式')+' · 合计 '+value.maxUpdateMiB+' MiB';explain();}
async function request(method,body,path='/api/settings'){const response=await fetch(path,{method,headers:{'content-type':'application/json','x-keeper-settings-session':token},body:body?JSON.stringify(body):undefined,cache:'no-store'});const data=await response.json();if(!response.ok)throw new Error(data.error||'请求失败');return data;}
easy.addEventListener('change',changed);limit.addEventListener('input',changed);
document.getElementById('reset').addEventListener('click',()=>{easy.checked=false;limit.value='8';explain();note('已填入默认值。点击“保存设置”后生效。');});
document.getElementById('settings').addEventListener('submit',async(event)=>{event.preventDefault();if(!event.isTrusted)return;const amount=Number(limit.value);if(!Number.isInteger(amount)||amount<1||amount>64){note('请输入 1–64 的整数。',true);return;}fields.disabled=true;note('正在保存…');try{display(await request('POST',{expectedRevision:revision,values:{easyMode:easy.checked,maxUpdateMiB:amount}}));note('保存成功。下一次操作将使用这些设置。');}catch(error){note(error.message,true);}finally{fields.disabled=false;}});
(async()=>{try{display(await request('GET'));fields.disabled=!token;note(token?'当前设置已保存。':'此链接为只读页面。请在聊天中调用“打开 Keeper 设置”，使用自动打开的浏览器页面编辑。',!token);}catch(error){note(error.message,true);}})();
const el=id=>document.getElementById(id),scope=el('scope'),override=el('override'),addr=el('url'),pid=el('project-id'),hook=el('hook');
const profileFields=el('profile-fields'),scopeNames={builtin:'内置默认',local:'本机配置文件或环境变量',default:'本机默认',project:'当前项目',session:'当前会话'};
let profile;
scope.selectedIndex=${initialScope === "session" ? 2 : initialScope === "project" ? 1 : 0};
const targetText=target=>target.url+' · '+(target.projectId||'加入时选择工程');
function feedback(text,error=false){el('profile-status').textContent=text;el('profile-status').className=error?'error':'';}
function showTarget(){el('target-fields').hidden=!override.checked;addr.required=override.checked;}
function selectScope(){
  const selected=scope.value, values=profile.overrides[selected]||{};
  let inherited=profile.initial,enabled=inherited.hookEnabled;
  for(const level of ['default','project','session']){
    if(level===selected)break;
    const previous=profile.overrides[level];
    if(previous?.target)inherited=previous.target;
    if(previous?.hookEnabled!==undefined)enabled=previous.hookEnabled;
  }
  el('path').textContent=selected==='default'?'所有沿用默认值的 Codex 项目':selected==='project'?profile.root:'仅此会话生效，同目录其他会话不受影响';
  hook.options[0].textContent=(selected==='default'?'使用内置默认':'沿用上一级')+'（'+(enabled?'开启':'关闭')+'）';
  hook.value=values.hookEnabled===undefined?'':values.hookEnabled?'on':'off';
  override.checked=!!values.target;
  addr.value=(values.target||inherited).url;
  pid.value=(values.target||inherited).projectId||'';
  el('inherited').textContent='继承的连接为 '+targetText(inherited);
  el('inherit').textContent=selected==='default'?'恢复本机初始值':'恢复继承';
  el('inherit').disabled=!profile.overrides[selected];
  showTarget();feedback('');
}
function renderProfile(data){
  profile=data;
  const active=profile.effective;
  el('effective').textContent='当前连接 · '+scopeNames[active.scope]+'\\n'+targetText(active)+'\\n后台同步'+(active.hookEnabled?'已开启':'已关闭')+' · '+scopeNames[active.hookScope];
  scope.options[1].disabled=!profile.root;
  scope.options[2].disabled=!profile.session;
  el('connection').hidden=false;profileFields.disabled=false;
  selectScope();
}
async function saveProfile(reset){
  const values={};
  if(!reset && hook.value)values.hookEnabled=hook.value==='on';
  if(!reset && override.checked){
    values.target={url:addr.value.trim()};
    if(pid.value.trim())values.target.projectId=pid.value.trim();
  }
  profileFields.disabled=true;
  try{
    renderProfile(await request('POST',{scope:scope.value,values:Object.keys(values).length?values:null,expectedRevision:profile.revision},'/api/luojian'));
    feedback(scopeNames[scope.value]+'已保存。请以上方当前生效的连接为准。');
  }catch(error){feedback(error.message,true);}finally{profileFields.disabled=false;}
}
scope.addEventListener('change',selectScope);
override.addEventListener('change',showTarget);
el('use-local').addEventListener('click',()=>{
  override.checked=true;
  addr.value='${defaultUrl}';
  pid.value='';
  showTarget();
  feedback('已填入本机地址。若络简使用其他端口，请修改后点击「保存此范围」。');
});
el('profiles').addEventListener('submit',event=>{event.preventDefault();if(event.isTrusted)void saveProfile(false);});
el('inherit').addEventListener('click',event=>{if(event.isTrusted)void saveProfile(true);});
if(token)request('GET',null,'/api/luojian').then(renderProfile).catch(error=>{el('connection').hidden=false;feedback(error.message,true);});
</script></body></html>`;
}
