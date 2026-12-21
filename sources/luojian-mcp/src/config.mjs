import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Agent } from "undici";
import { defaultUrl, resolveProfile } from "./profiles.mjs";
import { pairing, downloadServerCA, localServerCA, serverAddress } from "./server-ca.mjs";
import { desktopNickname, loadLocalNickname, nicknameSchema, personalNickname } from "./nickname.mjs";
import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
export const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const absolute = z.string().refine(value => path.isAbsolute(value));
const settings = z.object({
  url: z.string().default(defaultUrl),
  projectId: id.optional(),
  role: z.enum(["editor", "reader"]).optional(),
  nickname: nicknameSchema.optional(),
  password: z.string().min(1).optional(),
  sessionToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  wpsIdentity: key.optional(),
  newPassword: z.string().min(1).optional(),
  newReaderPassword: z.string().min(1).optional(),
  demoKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  fileRoot: absolute.optional(),
  caFile: absolute.optional(),
  caFingerprint: z.string().min(1).optional()
}).strict();

export class Problem extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.details = { code, message, ...details };
  }
}

export function configuration(raw) {
  const parsed = settings.safeParse(raw);
  if (!parsed.success) throw new Problem("CONFIG", "Invalid configuration. Check " +
    parsed.error.issues.map(i => i.path.join(".") || "field names").join(", "));
  const config = parsed.data;
  if (config.caFingerprint || config.url.includes("#sha256=")) {
    if (config.caFile) throw new Problem("CONFIG", "Choose either caFile or the MCP pairing address.");
    try {
      const { origin, fingerprint } = pairing(config.url, config.caFingerprint);
      config.url = origin;
      config.caFingerprint = fingerprint;
    } catch (error) { throw new Problem("CONFIG", error.message); }
  }
  const url = URL.parse(config.url);
  if (!url || url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Problem("CONFIG", "Use an HTTPS server URL without credentials, query or fragment. HTTP is limited to loopback.");
  }
  if ((config.password || config.sessionToken) && !config.projectId) {
    throw new Problem("CONFIG", "Bind the password or session to one projectId.");
  }
  if (config.password && config.sessionToken) throw new Problem("CONFIG", "Choose password or sessionToken.");
  return { ...config, url: url.href.replace(/\/+$/, "") };
}

export async function loadConfig(env = process.env, profile) {
  try { profile ??= await resolveProfile({}, env); }
  catch (error) { throw new Problem("CONFIG", error.message); }
  const { filename, config: source } = profile;
  const raw = { ...source };
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Problem("CONFIG", "TLS verification must be enabled.");
  const address = raw?.url;
  if (typeof address === "string" && address.startsWith("http://")) {
    try { raw.url = await serverAddress(address); }
    catch (error) { throw new Problem("CONFIG", error.message); }
  }
  const config = configuration(raw);
  config.issuer = "system";
  const auto = !config.caFile && config.url.startsWith("https://") &&
    new URL(config.url).origin === config.url;
  if (config.caFingerprint || auto) {
    if (config.url === defaultUrl && !config.caFingerprint) {
      // Keep connection usable before the local server starts. Resolve the
      // issuer before even looking up browser grants on the first real call.
      let pending;
      config.prepareTLS = () => pending ??= pairServer(config, address).catch(error => {
        pending = undefined;
        throw error;
      });
    } else await pairServer(config, address);
  } else if (config.caFile) {
    try {
      const cert = await readFile(config.caFile, "utf8");
      config.issuer = new X509Certificate(cert).fingerprint256;
      config.dispatcher = new Agent({ connect: { ca: cert } });
    } catch {
      throw new Problem("CONFIG", "Cannot load caFile. Check the PEM certificate and Node version, or use NODE_EXTRA_CA_CERTS.");
    }
  }
  let nickname = personalNickname(config.nickname);
  if (!nickname) {
    try {
      nickname = await loadLocalNickname();
    } catch {
      // A damaged nickname file must not prevent reads or use of an authorized session.
    }
  }
  nickname ??= await desktopNickname();
  return Object.assign(config, { nickname, configFile: filename, downloadRoot: config.fileRoot ?? path.join(homedir(), "Downloads", "Luojian") });
}

async function pairServer(config, address) {
  try {
    const hasCredentials = Boolean(config.password || config.sessionToken || config.wpsIdentity ||
      config.newPassword || config.newReaderPassword || config.demoKey);
    const ca = config.caFingerprint ? await downloadServerCA(config.url, config.caFingerprint)
      : await localServerCA(config.url, { address, hasCredentials });
    if (ca) {
      // Each profile owns its TLS pool and never replaces process-wide trust.
      config.issuer = ca.fingerprint256;
      config.dispatcher = new Agent({ connect: { ca: ca.toString() } });
    }
  } catch (error) { throw new Problem("CONFIG", error.message); }
}
