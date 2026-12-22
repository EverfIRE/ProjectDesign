import { createHash, randomUUID } from "node:crypto";
import { lstat, open, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, parse } from "node:path";
import { z } from "zod";
import { assertSecureOwnerFileMetadata, prepareSecureCache, validateCacheFile } from "../security/cache.js";
import { withProcessLease } from "../security/process-lock.js";
import type { Actor, Progress, Target } from "./types.js";

export const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const short = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\p{C}]+$/u);
export const directory = z.array(short.refine(s => !/[/\\]/u.test(s) && s !== "." && s !== "..")).min(1).max(31);
export const identifier = z.string().regex(/^[a-zA-Z0-9_][.a-zA-Z0-9_-]{0,79}$/);
export const rootInput = z.string().min(1).max(4096);
const description = z.string().trim().max(1600).default("");
export const recordSchema = z
  .object({
    taskId: short.optional(),
    status: short.optional(),
    criteria: description.optional(),
    knowledge: z.object({
      pageId: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/).optional(),
      title: short.optional(),
      system: short.optional(),
      directory: directory.optional(),
      scope: description.optional(),
      rationale: description.optional(),
      impact: description.optional()
    }).strict().optional(),
    task: short,
    kind: z.enum([
      "development",
      "research",
      "fix",
      "test",
      "delivery",
      "blocker",
      "decision",
      "acceptance",
      "correction"
    ]),
    summary: z.string().trim().min(3).max(300),
    details: description,
    verification: z.string().trim().min(1).max(800),
    evidence: z.array(z.string().trim().min(1).max(350)).min(1).max(10),
    next: description,
    blocker: description,
    current: description,
    artifacts: z
      .array(z.object({ name: short, version: short, reference: z.string().trim().min(1).max(512) }).strict())
      .max(8)
      .default([]),
    corrects: identifier.optional()
  })
  .strict();
export function checkText(value: unknown) {
  // Inspect actual field contents, including embedded JSON and quoted assignments.
  const strings: string[] = [];
  JSON.stringify(value, (_key, item) => {
    if (typeof item === "string") strings.push(item);
    return item;
  });
  const source = strings.join("\n");
  if (/〔Keeper |(?:^|\n)\s*(?:user|assistant|system|用户|助手)\s*[:：]/iu.test(source))
    throw Error("请提炼阶段结论，不要提交聊天原文或内部记录标记。");
  if (
    /(?:-----BEGIN [^-]*PRIVATE KEY|(?:api[-_ ]?key|password|passwd|secret|authorization|cookie|token|密码|密钥|令牌)["']?[ \t]*(?:=|:|：)[ \t]*["']?[^\s"'\]]+|\bbearer\s+[\w.-]+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-zA-Z0-9_-]{12,}|https?:\/\/[^/"\s]+:[^/"\s]+@|[?&](?:sig|signature|access_token|token|api_key|key|code|x-amz-signature)=)/iu.test(
      source
    )
  )
    throw Error("发现疑似凭据，未保存也未发送。请脱敏后重新提交。");
}
export function reviewReasons(event: Progress, flag: boolean, easyMode = false): string[] {
  const reasons: string[] = [];
  const text = JSON.stringify(event);
  if (flag) reasons.push("提交者要求核对");
  if (!easyMode) {
    if (
      event.kind === "acceptance" ||
      /验收(完成|通过|合格)|通过验收|最终完成|正式上线|final acceptance|signed off/iu.test(text)
    )
      reasons.push("最终验收或上线");
    if (
      event.kind === "decision" ||
      /重大决策|决定采用|架构决策|调整交付日期|变更负责人|已批准|approved decision/iu.test(text)
    )
      reasons.push("设计或管理决策");
    if (event.kind === "correction" || event.corrects) reasons.push("更正历史记录");
  }
  if (
    /(?:敏感|机密|保密|个人信息|客户名单|身份证|手机号|密码|密钥|令牌|凭据|secret|confidential|password|token\b|[\w.+-]+@[\w.-]+\.\w+|\b1[3-9]\d{9}\b|(?:\/Users\/|\/home\/|[a-z]:\\\\))/iu.test(
      text
    )
  )
    reasons.push("可能含敏感内容");
  return reasons;
}

export type Binding = Target & {
  key: string;
  origin: string;
  workspaceId: string;
  actor: Actor;
  generation: string;
  automatic?: boolean;
};
export type Pending = { key: string; event: Progress; review: boolean; turn: string; reasons: string[];
  check?: { proof: import("./tracker-plan.js").Proof; revision: number; applied: boolean };
};
export type State = {
  root: string;
  // Persist an explicit opt-out even after the last module has been detached.
  autoBindDisabled?: boolean;
  bindings: Binding[];
  pending: Pending[];
  receipts: {
    id: string;
    duplicateOf?: string;
    contentHash: string;
    turn: string;
    key: string;
    revision: number;
    result: "saved" | "discarded";
  }[];
};

// Hooks and the stdio MCP process can have different PLUGIN_DATA directories.
// Never take a binding or an approval from the checked-out repository.
export function developmentStore(cacheDirectory = join(homedir(), ".config", "project-design-keeper", "development")) {
  const path = (root: string) => join(cacheDirectory, hash(root) + ".json");
  async function canonical(input: string) {
    if (!isAbsolute(input)) throw Error("请使用开发工程的绝对目录。");
    const root = await realpath(input);
    if (!(await lstat(root)).isDirectory() || root === parse(root).root || root === homedir())
      throw Error("请选择具体的工程目录。");
    return root;
  }
  async function repositoryBoundary(path: string) {
    try {
      // A worktree or submodule has a gitfile, not necessarily a directory.
      await lstat(join(path, ".git"));
      return true;
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
      return false;
    }
  }
  async function find(input: string) {
    let root = await canonical(input);
    while (root !== dirname(root)) {
      try {
        await lstat(path(root));
        return root;
      } catch (error: any) {
        if (error.code !== "ENOENT") throw error;
      }
      if (await repositoryBoundary(root)) return;
      root = dirname(root);
    }
  }
  async function access<T>(root: string, run: (state: State) => Promise<T>, write = false) {
    const layout = await prepareSecureCache({ cacheDirectory }, root);
    return withProcessLease({ layout, projectRoot: root, now: Date.now }, async (lease) => {
      const file = path(root);
      await validateCacheFile(layout, file, true);
      let state: State = { root, bindings: [], pending: [], receipts: [] };
      try {
        const handle = await open(file, "r");
        try {
          const info = await handle.stat({ bigint: true });
          assertSecureOwnerFileMetadata(info, file, 1n);
          if (info.size > 4_194_304n) throw Error("同步队列文件过大。");
          state = JSON.parse(await handle.readFile("utf8"));
          if (state.root !== root) throw Error("目录绑定不一致。");
        } finally {
          await handle.close();
        }
      } catch (error: any) {
        if (error.code !== "ENOENT") throw error;
      }
      const result = await run(state);
      if (write) {
        state.receipts = state.receipts.slice(-256);
        const text = JSON.stringify(state);
        if (Buffer.byteLength(text) > 4_194_304) throw Error("同步队列已满，请处理待确认记录。");
        const tmp = join(layout.root, "." + randomUUID() + ".tmp");
        const handle = await open(tmp, "wx", 0o600);
        try {
          await handle.writeFile(text);
          await handle.sync();
          await handle.close();
          await validateCacheFile(layout, file, true);
          await lease.assertOwned();
          await rename(tmp, file);
        } finally {
          await handle.close();
          await unlink(tmp).catch(() => {});
        }
      }
      return result;
    });
  }
  return { canonical, find, access, read: (root: string) => access(root, async (s) => s) };
}
export type Store = ReturnType<typeof developmentStore>;
