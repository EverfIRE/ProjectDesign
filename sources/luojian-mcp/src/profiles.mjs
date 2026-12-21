import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

// Shared by the two independently bundled plugins. Never discover settings in
// the working tree. Only the user's local panel can publish profile overrides.
// Luojian's first local HTTPS origin with its standard host and port.
export const defaultUrl = "https://127.0.0.1:3210";
export const profileDirectory = () => join(homedir(), ".config", "luojian-mcp", "profiles");
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const owner = stat => process.platform === "win32" || stat.uid === process.getuid();
const missing = error => error.code === "ENOENT";
const invalid = () => { throw Error("络简配置无效，请检查本机配置和权限。"); };
const validId = value => typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(value);
const fields = ["url", "projectId", "role", "nickname", "password", "sessionToken", "wpsIdentity",
  "newPassword", "newReaderPassword", "demoKey", "fileRoot", "caFile", "caFingerprint"];
const envName = field => "LUOJIAN_" + field.replace(/[A-Z]/g, c => "_" + c).toUpperCase();
export const profileEnvNames = fields.map(envName);

export function sessionFrom(meta, env = process.env) {
  const turn = meta?.["x-codex-turn-metadata"];
  const id = meta?.sessionId ?? turn?.session_id ?? meta?.threadId ?? turn?.thread_id ??
    env.CODEX_SESSION_ID ?? env.CODEX_THREAD_ID;
  if (id === undefined) return;
  if (typeof id !== "string" || !id || id.length > 512) invalid();
  return id;
}

async function directory(create) {
  const root = profileDirectory();
  for (const dir of [dirname(root), root]) {
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    let info;
    try { info = await lstat(dir); }
    catch (error) { if (missing(error)) return false; throw error; }
    if (!info.isDirectory() || !owner(info) ||
        (process.platform !== "win32" && (info.mode & 0o022))) invalid();
  }
  return true;
}

async function readLocal(name) {
  if (!await directory(false)) return;
  const file = join(profileDirectory(), name);
  let before;
  try { before = await lstat(file); }
  catch (error) { if (missing(error)) return; throw error; }
  if (!before.isFile() || !owner(before) || before.nlink !== 1 || before.size > 1048576 ||
      (process.platform !== "win32" && (before.mode & 0o077))) invalid();
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (before.ino !== info.ino || before.dev !== info.dev) invalid();
    try { return JSON.parse(await handle.readFile("utf8")); } catch { invalid(); }
  } finally { await handle.close(); }
}

async function publish(name, value, beforeRename) {
  const root = profileDirectory();
  const bytes = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(bytes) > 1048576) invalid();
  await directory(true);
  const tmp = join(root, "." + randomUUID() + ".tmp");
  const handle = await open(tmp, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    await beforeRename?.();
    await rename(tmp, join(root, name));
  } finally {
    await handle.close();
    await unlink(tmp).catch(() => {});
  }
}

async function projectRoot(input, records = {}) {
  if (typeof input !== "string" || !isAbsolute(input)) invalid();
  const root = await realpath(input);
  if (!(await lstat(root)).isDirectory() || root === homedir() || dirname(root) === root) invalid();
  for (let dir = root; dirname(dir) !== dir && dir !== homedir(); dir = dirname(dir)) {
    if (Object.hasOwn(records, "project-" + digest(dir))) return dir;
    try { await lstat(join(dir, ".git")); return dir; }
    catch (error) { if (!missing(error)) throw error; }
  }
  return root;
}

const contextFile = sessionId => "cwd-" + digest(sessionId) + ".json";
// Codex passes the session to tools and the directory to hooks. Keep the
// association out of the repository and never store prompts or transcripts.
export async function rememberContext(sessionId, cwd) {
  if (!sessionId) return;
  const root = await projectRoot(cwd);
  const name = contextFile(sessionId);
  const previous = await readLocal(name);
  const now = Date.now();
  if (previous?.root === root && now - previous.at < 86400000) return;
  await publish(name, { root, at: now });
  // A resumed session refreshes its mapping on prompt submission. Never
  // remove saved overrides or pending work when pruning inactive mappings.
  for (const entry of await readdir(profileDirectory())) {
    if (!/^cwd-[a-f0-9]{64}\.json$/.test(entry) || entry === name) continue;
    const file = join(profileDirectory(), entry);
    try { if (now - (await lstat(file)).mtimeMs > 90 * 86400000) await unlink(file); }
    catch { /* best effort */ }
  }
}

function checkKeys(obj, keys) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || Object.keys(obj).some(k => !keys.includes(k))) invalid();
}
export function validateOverride(value) {
  checkKeys(value, ["target", "hookEnabled"]);
  if (!Object.keys(value).length || ("hookEnabled" in value && typeof value.hookEnabled !== "boolean")) invalid();
  if ("target" in value) {
    checkKeys(value.target, ["url", "projectId"]);
    const { url, projectId } = value.target;
    if (typeof url !== "string" || url.length > 2048 || (projectId !== undefined && !validId(projectId))) invalid();
    const clean = url.replace(/[\u200b-\u200d\ufeff]/gu, "").trim();
    let parsed;
    try { parsed = new URL(clean); } catch { invalid(); }
    if (/[?#@\\\s]/u.test(clean) || !/^https?:\/\//i.test(clean) || parsed.pathname !== "/" ||
        (parsed.protocol !== "https:" && !(parsed.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)))) invalid();
    return { ...value, target: { url: parsed.origin, ...(projectId && { projectId }) } };
  }
  return value;
}

async function base(env) {
  let raw = {};
  const filename = env.LUOJIAN_CONFIG || join(homedir(), ".config", "luojian-mcp", "config.json");
  if (!env.LUOJIAN_CONFIG && profileEnvNames.some(name => env[name] !== undefined)) {
    if (!env.LUOJIAN_URL) throw Error("Set LUOJIAN_URL with environment settings.");
    for (const field of fields) if (env[envName(field)] !== undefined) raw[field] = env[envName(field)];
  } else {
    try { raw = JSON.parse((await readFile(filename, "utf8")).replace(/^\uFEFF/, "")); }
    catch (error) {
      if (!missing(error) || env.LUOJIAN_CONFIG) throw Error("Cannot read Luojian configuration JSON.");
    }
  }
  checkKeys(raw, fields);
  // Preserve the exact origin of old credentials, file roots and CA pins.
  // localhost and 127.0.0.1 are distinct authorization scopes.
  if (raw.url === undefined && Object.keys(raw).some(k => !["nickname", "role", "projectId"].includes(k))) {
    raw.url = "https://localhost:3210";
  }
  let address;
  try { address = new URL(raw.url ?? defaultUrl); } catch { invalid(); }
  if (address.username || address.password || address.search ||
      (address.hash && !/^#sha256=[a-f\d]{64}$/i.test(address.hash)) ||
      !["https:", "http:"].includes(address.protocol) ||
      (raw.projectId !== undefined && !validId(raw.projectId))) invalid();
  address.hash = "";
  return { filename, raw, url: address.href.replace(/\/+$/, "") };
}

async function layers({ root, sessionId } = {}) {
  const remembered = !root && sessionId ? await readLocal(contextFile(sessionId)) : undefined;
  if (remembered !== undefined && typeof remembered?.root !== "string") invalid();
  const cwd = root ?? remembered?.root;
  const saved = await readLocal("overrides.json");
  const records = saved === undefined ? {} : saved;
  if (!records || typeof records !== "object" || Array.isArray(records)) invalid();
  const path = cwd ? await projectRoot(cwd, records) : undefined;
  const keys = { default: "default" };
  if (path) keys.project = "project-" + digest(path);
  if (sessionId) keys.session = "session-" + digest(sessionId);
  const overrides = {};
  for (const [scope, key] of Object.entries(keys)) {
    if (Object.hasOwn(records, key)) overrides[scope] = validateOverride(records[key]);
  }
  return { keys, path, overrides, records };
}

export async function resolveProfile(context = {}, env = process.env) {
  const { keys, path, overrides } = await layers(context);
  const { filename, raw, url } = await base(env);
  const initial = { url, projectId: raw.projectId, hookEnabled: true, scope: raw.url ? "local" : "builtin", hookScope: "builtin" };
  let effective = initial;
  for (const [scope, item] of Object.entries(overrides)) {
    if (item.target) effective = { ...effective, scope, url: item.target.url, projectId: item.target.projectId };
    if (item.hookEnabled !== undefined) effective = { ...effective, hookScope: scope, hookEnabled: item.hookEnabled };
  }
  const selected = keys[effective.scope];
  const namespace = selected ? digest([selected, effective.url, effective.projectId]) : undefined;
  const revision = digest([keys, overrides, initial]);
  const view = { root: path, session: !!keys.session, initial, overrides, effective, revision };
  // Never return the private source through MCP or the settings panel.
  let config = raw;
  if (selected && (effective.url !== url || effective.projectId !== raw.projectId)) {
    config = { url: effective.url, projectId: effective.projectId, nickname: raw.nickname, role: raw.role };
    if (effective.url === url) {
      config.url = raw.url ?? url;
      config.caFile = raw.caFile;
      config.caFingerprint = raw.caFingerprint;
    }
  }
  return { view, namespace, config, filename, identity: digest([namespace, config, filename]) };
}

// Caller serializes edits across panel processes using Keeper's process lease.
export async function saveProfile(context, scope, value, revision, beforeRename) {
  const { keys, records } = await layers(context);
  if (!Object.hasOwn(keys, scope)) invalid();
  const current = await resolveProfile(context);
  if (current.view.revision !== revision) throw Object.assign(Error("设置已变化，请刷新后重试。"), { status: 409 });
  if (value === null) delete records[keys[scope]];
  else records[keys[scope]] = validateOverride(value);
  await publish("overrides.json", records, beforeRename);
  return (await resolveProfile(context)).view;
}
