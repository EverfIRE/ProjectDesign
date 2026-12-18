import { randomBytes, createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { Problem } from "./config.mjs";
import { readGrant, saveGrant, forgetGrant, isSecret } from "./grants.mjs";

function launch(url) {
  if (process.env.LUOJIAN_MCP_BROWSER === "manual" || process.env.SSH_CONNECTION) return false;
  const win = process.platform === "win32", mac = process.platform === "darwin";
  if (!win && !mac && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const command = win ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "rundll32.exe")
    : mac ? "/usr/bin/open" : "/usr/bin/xdg-open";
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^LUOJIAN_/i.test(key)));
  return new Promise(resolve => {
    const child = spawn(command, win ? ["url.dll,FileProtocolHandler", url] : [url], {
      shell: false, windowsHide: true, stdio: "ignore", env
    });
    const timer = setTimeout(() => { child.unref(); resolve(true); }, 1200);
    child.once("error", () => { clearTimeout(timer); resolve(false); });
    child.once("exit", code => { clearTimeout(timer); resolve(code === 0); });
  });
}

async function storage(task) {
  try { return await task; }
  catch { throw new Problem("MCP_STORAGE", "无法安全访问本机授权。请检查当前系统用户的络简 MCP 配置目录及权限。"); }
}

// No transport response text or service errors are forwarded to the model.
// Only the browser URL (one-use public request id) can leave the process.
export class BrowserLogin {
  pending = new Map();
  active = new Map();

  constructor(client) {
    this.client = client;
    this.config = client.config;
  }

  get available() {
    const url = new URL(this.config.url);
    return url.protocol === "https:" && url.origin === this.config.url;
  }

  async post(action, body, signal) {
    if (!this.available) throw new Problem("MCP_HTTPS_REQUIRED", "请配置服务器的 HTTPS 根地址。");
    try {
      const timeout = AbortSignal.timeout(20000);
      return await this.client.request("mcp-login/" + action, {
        method:"POST", body, signal:signal ? AbortSignal.any([signal, timeout]) : timeout
      });
    } catch (error) {
      const status = error.details?.status;
      if (action === "resume" && status === 401 && error.details.code === "MCP_LOGIN_REQUIRED") return null;
      if (action === "revoke" && status === 401 && error.details.code === "MCP_LOGIN_REQUIRED") return null;
      if (action === "poll" && status === 401) throw new Problem("MCP_LOGIN_EXPIRED", "确认登录的身份已失效，请重新调用 join_project。");
      if (status === 409 && error.details.code === "MCP_GRANT_LIMIT") {
        throw new Problem("MCP_GRANT_LIMIT", "工程已达到本机授权数量上限，请联系管理员撤销闲置授权。");
      }
      if (status === 403) throw new Problem("MCP_LOGIN_DENIED", "授权被拒绝或当前账号权限不足。");
      if (status === 410) throw new Problem("MCP_LOGIN_EXPIRED", "授权请求已过期，请重新调用 join_project。");
      if (status === 404 && action === "start") throw new Problem("MCP_LOGIN_UNAVAILABLE", "请确认工程编号，并升级服务端以使用浏览器授权。");
      throw new Problem("MCP_LOGIN_FAILED", "未能确认授权结果，请检查服务器、证书及网络后重试。", { status });
    }
  }

  async accept(projectId, result, grant, verifier) {
    const fresh = Boolean(verifier);
    if (!isSecret(result?.token) || result?.project?.id !== projectId ||
        !["reader","editor"].includes(result?.role) || (this.config.role && this.config.role !== result.role) ||
        (fresh && (!isSecret(grant) || grant === result.token))) {
      throw new Problem("MCP_SESSION", "授权的工程或角色与配置不符，请核实账号及权限。");
    }
    if (fresh) {
      try { await storage(saveGrant(this.config, projectId, grant)); }
      catch (error) {
        await this.post("revoke", { projectId, grant }, AbortSignal.timeout(5000)).catch(() => {});
        throw error;
      }
    }
    const output = this.client.accept(result, projectId);
    this.client.sessions.get(projectId).browser = true;
    // Even if a server echoes a credential inside a display field, do not
    // return the secret or retain a second copy to sanitize later tool calls.
    return JSON.parse(this.client.sanitize(output, [grant, verifier]));
  }

  async resume(projectId, signal) {
    const grant = await storage(readGrant(this.config, projectId));
    if (!grant) return null;
    const result = await this.post("resume", { projectId, grant }, signal);
    if (result) return this.accept(projectId, result, grant);
    await storage(forgetGrant(this.config, projectId, grant));
    return null;
  }

  async join(projectId, signal, resumeOnly = false) {
    const running = this.active.get(projectId);
    if (running) return running;
    const work = this.authorize(projectId, signal, resumeOnly);
    this.active.set(projectId, work);
    try { return await work; }
    finally { this.active.delete(projectId); }
  }

  async authorize(projectId, signal, resumeOnly) {
    const resumed = await this.resume(projectId, signal);
    if (resumed) {
      this.pending.delete(projectId);
      return resumed;
    }
    if (resumeOnly) throw new Problem("MCP_LOGIN_REQUIRED", "请重新调用 join_project 完成授权。");
    const { role, url } = this.config;
    const deadline = Date.now() + 30000;
    for (const [id, pending] of this.pending) if (pending.expiresAt <= Date.now()) this.pending.delete(id);
    let pending = this.pending.get(projectId);
    if (!pending) {
      const { access } = await this.client.request("projects/" + projectId + "/access", { signal });
      if (access?.mode === "open" || (access?.mode === "public-read" && role !== "editor")) {
        return this.client.directJoin(projectId, signal);
      }
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const start = await this.post("start", { projectId, role, challenge }, signal);
      const expiresAt = typeof start?.expiresAt === "string" ? Date.parse(start.expiresAt) : start?.expiresAt;
      if (!isSecret(start?.requestId) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
        throw new Problem("MCP_LOGIN_INVALID", "服务器登录请求无效，请检查版本和系统时间。");
      }
      pending = { requestId:start.requestId, verifier, expiresAt:Math.min(expiresAt, Date.now() + 300000),
        loginUrl:url + "/mcp-login.html#" + start.requestId };
      this.pending.set(projectId, pending);
      pending.automatic = await launch(pending.loginUrl);
      if (!pending.automatic) throw this.prompt(pending);
    }
    try {
      while (Date.now() < pending.expiresAt) {
        const result = await this.post("poll", { requestId:pending.requestId, verifier:pending.verifier }, signal);
        if (result?.state === "approved") {
          this.pending.delete(projectId);
          return this.accept(projectId, result, result.grant, pending.verifier);
        }
        if (result?.state !== "pending") throw new Problem("MCP_LOGIN_INVALID", "服务器登录状态无效。");
        if (!pending.automatic || Date.now() >= deadline) throw this.prompt(pending);
        await delay(1500, undefined, { signal });
      }
      throw new Problem("MCP_LOGIN_EXPIRED", "授权请求已过期，请重新调用 join_project。");
    } catch (error) {
      if (["MCP_LOGIN_DENIED","MCP_LOGIN_EXPIRED","MCP_LOGIN_INVALID"].includes(error.details?.code)) this.pending.delete(projectId);
      throw error;
    }
  }

  prompt({ loginUrl, expiresAt }) {
    return new Problem("MCP_LOGIN_PENDING", "请在本机浏览器打开 loginUrl 并确认授权，随后在同一 MCP 进程再次调用 join_project。", { loginUrl, expiresAt });
  }

  async logout(projectId, signal) {
    this.client.checkTarget(projectId);
    if (this.active.has(projectId)) throw new Problem("MCP_LOGIN_BUSY", "请先取消正在进行的登录。");
    this.pending.delete(projectId);
    this.client.sessions.delete(projectId);
    const grant = this.available && await storage(readGrant(this.config, projectId));
    if (grant) {
      await this.post("revoke", { projectId, grant }, signal);
      await storage(forgetGrant(this.config, projectId, grant));
    }
    return { projectId, signedOut:true, grantRemoved:Boolean(grant) };
  }
}
