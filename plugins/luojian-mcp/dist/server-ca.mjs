import { X509Certificate, createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { get as getHttp } from "node:http";
import { get } from "node:https";
import { isIP } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { checkServerIdentity } from "node:tls";

function privateAddress(address) {
  address = address?.replace(/^::ffff:/, "");
  return address === "::1" || (isIP(address) === 4 &&
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address));
}

export async function serverAddress(input) {
  const url = URL.parse(input);
  if (url?.protocol !== "http:" || !privateAddress(url.hostname) || url.hostname.startsWith("127.")) return input;
  if (url.href !== url.origin + "/") throw Error("请使用完整的内网 IP 根地址。");
  // Only a port may be learned from the HTTP entry, never the destination host
  // or credentials. Ignore redirects and refuse all non-LAN HTTP URLs.
  const port = await new Promise((resolve, reject) => {
    const fail = () => reject(Error("无法识别内网 HTTP 入口，请使用服务器的 HTTPS 地址。"));
    const req = getHttp(url.origin + "/api/v1/mcp/endpoint", {
      agent: false, signal: AbortSignal.timeout(4000)
    }, res => {
      res.on("error", fail);
      if (res.statusCode !== 200) { res.destroy(); return fail(); }
      let body = "";
      res.on("data", chunk => { body += chunk; if (body.length > 256) { res.destroy(); fail(); } });
      res.on("end", () => {
        try {
          const { httpsPort } = JSON.parse(body);
          if (Number.isInteger(httpsPort) && httpsPort > 0 && httpsPort <= 65535) return resolve(httpsPort);
        } catch {}
        fail();
      });
    });
    req.on("error", fail);
  });
  return new URL("https://" + url.hostname + ":" + port).origin;
}

// An administrator-supplied pin takes precedence over first-use pairing.
export function pairing(input, expected) {
  const url = URL.parse(input);
  const fragment = url?.hash.match(/^#sha256=([0-9a-f]{64})$/i)?.[1].toLowerCase();
  const pin = expected?.replace(/[:\s]/g, "").toLowerCase();
  if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" ||
      url.search || (url.hash && !fragment) || url.href !== url.origin + "/" + url.hash) {
    throw Error("请使用服务器管理页的 HTTPS MCP 连接地址。");
  }
  if ((expected !== undefined && !/^[0-9a-f]{64}$/.test(pin)) || (pin && fragment && pin !== fragment)) {
    throw Error("MCP 连接地址与指定的 SHA-256 指纹不一致。");
  }
  return { origin: url.origin, fingerprint: fragment || pin };
}

export function downloadServerCA(input, expected) {
  const { origin, fingerprint } = pairing(input, expected);
  if (!fingerprint) throw Error("请从服务器管理页复制含 SHA-256 指纹的 MCP 连接地址。");
  return requestCA(origin, fingerprint);
}

export function knownCertificate(address, root = path.join(homedir(), ".config", "luojian-mcp")) {
  const key = createHash("sha256").update(new URL(address).origin).digest("hex");
  return path.join(root, "known-servers", key + ".crt");
}

// A bare, explicitly configured LAN origin may learn the built-in issuer on
// first use. Do not silently enroll a profile carrying pre-existing secrets.
export async function localServerCA(origin, { address = origin, hasCredentials = false } = {}) {
  const file = knownCertificate(address);
  const previous = await readFile(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (previous) {
    const pin = new X509Certificate(previous).fingerprint256;
    return downloadServerCA(origin, pin);
  }
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{address:host}] : await lookup(host, {all:true}).catch(() => []);
  if (!addresses.length || !addresses.every(item => privateAddress(item.address))) return null;
  const ca = await requestCA(origin, undefined, hasCredentials);
  if (!ca) return null; // Already trusted server with its own certificate.
  await mkdir(path.dirname(file), {recursive:true,mode:0o700});
  try { await writeFile(file, ca.toString(), {flag:"wx",mode:0o600}); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (new X509Certificate(await readFile(file)).fingerprint256 !== ca.fingerprint256)
      throw Error("同一服务器的 SHA-256 指纹已发生变化，请重新核实。");
  }
  return ca;
}

function requestCA(origin, fingerprint, hasCredentials = false) {
  const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    // This isolated, credential-free GET retrieves untrusted public bytes.
    // No redirects, shared sockets, cookies or caller-provided headers.
    const request = get(origin + "/api/v1/mcp/ca.crt", {
      agent: false, rejectUnauthorized: false, signal: AbortSignal.timeout(8000)
    }, response => {
      response.on("error", reject);
      if (!fingerprint) {
        if (response.socket.authorized && (hasCredentials || response.statusCode !== 200)) {
          response.destroy(); return resolve(null);
        }
        if (hasCredentials || !privateAddress(response.socket.remoteAddress)) {
          response.destroy();
          return reject(Error("新地址首次连接请只填写内网地址，或用管理员提供的带指纹地址。未发送工程凭据。"));
        }
      }
      if (response.statusCode !== 200) {
        response.destroy();
        return reject(Error("服务器未提供公开证书，请确认络简已升级并使用内置 HTTPS 证书。"));
      }
      const peer = response.socket.getPeerCertificate();
      const chunks = [];
      let size = 0;
      response.on("data", chunk => {
        size += chunk.length;
        if (size > 16384) response.destroy(Error("服务器证书响应过大。"));
        else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8").trim().replaceAll("\r\n", "\n");
          const ca = new X509Certificate(text);
          if (!ca.ca || ca.toString().trim() !== text ||
              (!fingerprint && ca.subject !== "CN=Luojian Workspace Local CA") ||
              (fingerprint && ca.fingerprint256.replaceAll(":", "").toLowerCase() !== fingerprint)) {
            return reject(Error("服务器公开证书与 MCP 连接地址的 SHA-256 指纹不匹配，已停止。"));
          }
          const leaf = new X509Certificate(peer.raw);
          const now = Date.now();
          if (!ca.verify(ca.publicKey) || !ca.checkIssued(ca) || !leaf.checkIssued(ca) ||
              !leaf.verify(ca.publicKey) || checkServerIdentity(hostname, peer) ||
              ![ca, leaf].every(cert => Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))) {
            return reject(Error("证书签名、有效期或服务器地址校验失败。"));
          }
          resolve(ca);
        } catch { reject(Error("无法验证服务器公开证书。")); }
      });
    });
    request.on("error", () => reject(Error("无法下载服务器证书，请检查 MCP 连接地址及 HTTPS 端口。")));
  });
}
