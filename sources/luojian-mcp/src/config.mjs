import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
export const key = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const absolute = z.string().refine(value => path.isAbsolute(value));
const settings = z.object({
  url: z.string().default("https://localhost:3210"),
  projectId: id.optional(),
  role: z.enum(["editor", "reader"]).optional(),
  nickname: z.string().trim().min(1).max(48).default("络简 MCP"),
  password: z.string().min(1).optional(),
  sessionToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  wpsIdentity: key.optional(),
  newPassword: z.string().min(1).optional(),
  newReaderPassword: z.string().min(1).optional(),
  demoKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  fileRoot: absolute.optional(),
  caFile: absolute.optional()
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

export async function loadConfig(env = process.env) {
  // Never combine credentials from a saved profile with an environment-supplied origin.
  let raw = {};
  const filename = env.LUOJIAN_CONFIG || path.join(homedir(), ".config", "luojian-mcp", "config.json");
  if (!env.LUOJIAN_CONFIG && Object.keys(settings.shape).some(field => env[envName(field)] !== undefined)) {
    if (!env.LUOJIAN_URL) throw new Problem("CONFIG", "Set LUOJIAN_URL with environment settings.");
    for (const field of Object.keys(settings.shape)) {
      const name = envName(field);
      if (env[name] !== undefined) raw[field] = env[name];
    }
  } else {
    try {
      raw = JSON.parse((await readFile(filename, "utf8")).replace(/^\uFEFF/, ""));
    } catch (error) {
      if (error.code !== "ENOENT" || env.LUOJIAN_CONFIG) throw new Problem("CONFIG", "Cannot read Luojian configuration JSON.");
    }
  }
  const config = configuration(raw);
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new Problem("CONFIG", "TLS verification must be enabled.");
  if (config.caFile) {
    try {
      const cert = await readFile(config.caFile, "utf8");
      tls.setDefaultCACertificates([...tls.getCACertificates(), cert]);
    } catch {
      throw new Problem("CONFIG", "Cannot load caFile. Check the PEM certificate and Node version, or use NODE_EXTRA_CA_CERTS.");
    }
  }
  return { ...config, configFile: filename };
}

function envName(field) {
  return "LUOJIAN_" + field.replace(/[A-Z]/g, c => "_" + c).toUpperCase();
}
