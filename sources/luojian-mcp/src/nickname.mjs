import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

export const nicknameSchema = z.string().trim().min(1).max(48).refine(
  value => !/[\x00-\x1f\x7f]/.test(value)
);
const fileSchema = z.object({ format: z.literal("luojian-mcp-nickname"), nickname: nicknameSchema }).strict();
const run = promisify(execFile);

export function personalNickname(value) {
  const result = nicknameSchema.safeParse(value);
  if (!result.success || /^(?:[络洛]简\s*mcp|访客|本机用户)$/i.test(result.data)) return undefined;
  return result.data;
}

function accountName(value) {
  if (!value || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(value)) return undefined;
  const name = value.normalize("NFC").trim().slice(0, 48).replace(/[\ud800-\udbff]$/, "").trimEnd();
  if (/^(?:SYSTEM|LOCAL SERVICE|NETWORK SERVICE|DWM-\d+|UMFD-\d+)$/i.test(name)) return undefined;
  return personalNickname(name);
}

export async function desktopNickname() {
  let account;
  try {
    account = userInfo();
  } catch {
    return undefined;
  }
  const login = accountName(account.username);
  if (account.uid === 0 || !login) return undefined;
  try {
    const options = { timeout: 1500, maxBuffer: 4096, windowsHide: true };
    let display;
    if (process.platform === "win32") {
      const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const script = "$full='';try{$full=[string]([ADSI]('WinNT://'+$env:USERDOMAIN+'/'+$env:USERNAME+',user')).FullName.Value}catch{}" +
        ";[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write($full)";
      ({ stdout: display } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", script], options));
    } else if (process.platform === "darwin") {
      const { stdout } = await run("/usr/bin/id", ["-F"], options);
      display = stdout.trim();
    } else {
      const { stdout } = await run("/usr/bin/getent", ["passwd", String(account.uid)], options);
      display = stdout.split(":")[4]?.split(",")[0];
    }
    // Keep the local account selection consistent with Luojian's desktop launcher.
    const full = accountName(display);
    return full && /\p{Script=Han}/u.test(full) ? full : login;
  } catch {
    return login;
  }
}

function localNicknameFile() {
  return path.join(homedir(), ".config", "luojian-mcp", "nickname.json");
}

async function readNicknameFile(filename) {
  const file = await open(filename, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024) throw Error("无效的络简署名文件。");
    const bytes = Buffer.alloc(1025);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 1024) throw Error("无效的络简署名文件。");
    const result = fileSchema.safeParse(JSON.parse(bytes.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, "")));
    if (!result.success || !personalNickname(result.data.nickname)) throw Error("请导出当前用户的络简昵称。");
    return result.data;
  } finally {
    await file.close();
  }
}

export async function loadLocalNickname() {
  try {
    return (await readNicknameFile(localNicknameFile())).nickname;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function importNickname(filename) {
  const identity = await readNicknameFile(filename);
  const target = localNicknameFile();
  await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = target + "." + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(identity) + "\n", { flag: "wx", mode: 0o600 });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
