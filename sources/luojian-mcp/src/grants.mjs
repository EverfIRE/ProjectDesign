import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";

export const grantRoot = path.join(homedir(), ".config", "luojian-mcp", "grants");
const windows = process.platform === "win32";
export const isSecret = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

function fileFor(config, projectId) {
  const account = userInfo();
  const scope = [account.uid, account.username, config.url, config.issuer, projectId, config.role ?? "default"];
  return path.join(grantRoot, createHash("sha256").update(JSON.stringify(scope)).digest("hex") + ".grant");
}

async function directory(create) {
  // Never follow a redirected grant directory or a link to another user's file.
  for (const dir of [path.dirname(grantRoot), grantRoot]) {
    if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
    let stat;
    try { stat = await lstat(dir); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
    if (!stat.isDirectory() || (!windows && stat.uid !== process.getuid())) throw Error("Unsafe grant directory");
    if (!windows && (create || dir === grantRoot) && (stat.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
  }
  return true;
}

// The Windows process receives only a fixed script in argv. Fail closed if
// CurrentUser DPAPI is unavailable. Never downgrade to a plaintext fallback.
function dpapi(text, protect) {
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$v=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "$r=[Security.Cryptography.ProtectedData]::" + (protect ? "Protect" : "Unprotect") +
    "($v,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);" +
    "[Console]::Write([Convert]::ToBase64String($r))";
  const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: protect ? Buffer.from(text).toString("base64") : text, encoding: "utf8",
    windowsHide: true, timeout: 12000, maxBuffer: 16384
  });
  if (result.status !== 0 || !result.stdout) throw Error("DPAPI unavailable");
  return protect ? result.stdout : Buffer.from(result.stdout, "base64").toString();
}

export async function readGrant(config, projectId) {
  if (!await directory(false)) return;
  const name = fileFor(config, projectId);
  let before;
  try { before = await lstat(name); }
  catch (error) { if (error.code === "ENOENT") return; throw error; }
  if (!before.isFile() || before.nlink !== 1 || before.size > 16384 ||
      (!windows && (before.uid !== process.getuid() || (before.mode & 0o077)))) throw Error("Unsafe grant");
  const file = await open(name, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await file.stat();
    if (before.ino !== stat.ino || before.dev !== stat.dev || stat.nlink !== 1) throw Error("Grant changed");
    const saved = await file.readFile("utf8");
    const grant = windows ? dpapi(saved, false) : saved;
    if (!isSecret(grant)) throw Error("Invalid grant");
    return grant;
  } finally { await file.close(); }
}

export async function saveGrant(config, projectId, grant) {
  if (!isSecret(grant)) throw Error("Invalid grant");
  await directory(true);
  const target = fileFor(config, projectId);
  const temporary = target + "." + randomBytes(16).toString("hex");
  const file = await open(temporary, "wx", 0o600);
  try {
    try {
      await file.writeFile(windows ? dpapi(grant, true) : grant);
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export async function forgetGrant(config, projectId, grant) {
  if (grant && await readGrant(config, projectId) === grant) {
    await unlink(fileFor(config, projectId)).catch(error => { if (error.code !== "ENOENT") throw error; });
  }
}
