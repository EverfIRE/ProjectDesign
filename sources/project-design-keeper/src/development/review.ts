import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { launchBrowser } from "../settings/panel.js";

export type Request = {
  title: string;
  description: string;
  fields: Record<string, string>;
  changes?: unknown;
  accept: string;
  cancel: string;
  decide: (accept: boolean) => Promise<string>;
};
const html = (nonce: string) => `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>络简 · 研发记录确认</title>
<style nonce="${nonce}">
[hidden]{display:none!important}*{box-sizing:border-box}body{background:#f6f7f9;color:#1d2939;font:15px/1.6 system-ui;margin:0}
main{max-width:720px;margin:5vh auto;background:white;border:1px solid #e1e5ea;border-radius:14px;padding:clamp(18px,5vw,36px)}
h1{font-size:22px;line-height:1.35;margin:0 0 12px}p,dt,summary{color:#475569}
dl{display:grid;grid-template-columns:6em 1fr;gap:12px;padding:18px 0;border-block:1px solid #e1e5ea}
dd,pre{margin:0;overflow-wrap:anywhere;white-space:pre-wrap}pre{font-size:13px;max-height:300px;overflow:auto}
summary{cursor:pointer}footer{display:flex;gap:10px;justify-content:end;margin-top:20px;flex-wrap:wrap}
button{font:inherit;cursor:pointer;border:1px solid #d0d5dd;border-radius:7px;background:white;padding:7px 16px;color:inherit}
#yes{background:#2157be;color:white;border-color:#2157be}button:disabled{opacity:.5;cursor:wait}
</style>
<main><h1>络简研发记录</h1><p></p><dl hidden></dl>
<details hidden><summary>查看本次写入内容</summary><pre></pre></details>
<footer hidden><button id="no"></button><button id="yes"></button></footer>
<div role="status" aria-live="polite"></div></main>
<script nonce="${nonce}">
const key=location.hash.slice(1),get=s=>document.querySelector(s);
history.replaceState(null,'','/');
async function send(cmd){
 const res=await fetch('/'+cmd,{method:'POST',headers:{'X-Keeper-Review':key}});
 if(!res.ok)throw Error();
 return res.json()
}
function fail(){get('[role=status]').textContent='未能确认结果。确认页可能已过期、目标内容已变化或连接中断。请在 Codex 中检查绑定或记录回执后重新核对。'}
send('preview').then(data=>{
 get('h1').textContent=data.title;
 get('p').textContent=data.description;
 for(const [label,value] of Object.entries(data.fields)){
  if(!value)continue;
  const term=document.createElement('dt'),def=document.createElement('dd');
  term.textContent=label;def.textContent=value;get('dl').append(term,def);
 }
 if(data.changes){get('details').hidden=false;get('pre').textContent=JSON.stringify(data.changes,null,2)}
 get('dl').hidden=get('footer').hidden=false;
 for(const [id,cmd,label] of [['yes','confirm',data.accept],['no','cancel',data.cancel]]){
  const button=get('#'+id);button.textContent=label;
  button.onclick=async()=>{
   get('#yes').disabled=get('#no').disabled=true;
   const status=get('[role=status]');status.textContent='正在处理…';
   try{status.textContent=(await send(cmd)).message;get('footer').hidden=true}catch{fail()}
  }
 }
}).catch(fail)
</script></html>`;

export function createReview(launch = launchBrowser) {
  const panels = new Set<() => void>();
  const open = async (request: Request) => {
    if (panels.size >= 5) throw Error("请先处理已打开的确认页。");
    const secret = randomBytes(32).toString("hex"),
      nonce = randomBytes(18).toString("hex");
    let origin = "",
      used = false;
    const expires = Date.now() + 15 * 60_000;
    const server = createServer(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'nonce-" +
          nonce +
          "'; script-src 'nonce-" +
          nonce +
          "'"
      );
      const end = (code: number, data: unknown = {}) => {
        res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(data));
      };
      if (used || expires <= Date.now() || "http://" + req.headers.host !== origin) return end(403);
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html(nonce));
        return;
      }
      if (req.method !== "POST" || req.headers.origin !== origin || req.headers["x-keeper-review"] !== secret)
        return end(403);
      if (req.url === "/preview") return end(200, request);
      if (req.url !== "/confirm" && req.url !== "/cancel") return end(404);
      used = true;
      try {
        end(200, { message: await request.decide(req.url === "/confirm") });
      } catch {
        end(409);
      } finally {
        close();
      }
    });
    server.requestTimeout = 10_000;
    server.headersTimeout = 10_000;
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("无法打开确认页。");
    origin = "http://127.0.0.1:" + address.port;
    server.unref();
    const close = () => {
      clearTimeout(timer);
      panels.delete(close);
      server.close();
    };
    const timer = setTimeout(close, 15 * 60_000);
    timer.unref();
    panels.add(close);
    try {
      await launch(origin + "/#" + secret);
    } catch (error) {
      close();
      throw error;
    }
    return {
      status: "awaiting_confirmation",
      expiresAt: new Date(expires).toISOString(),
      message: "已在本机浏览器打开确认页。尚未写入，请由本人核对。"
    };
  };
  return {
    open,
    close: () => {
      for (const close of panels) close();
    }
  };
}
