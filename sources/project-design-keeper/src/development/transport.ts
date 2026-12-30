import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { profileEnvNames, type ProfileContext } from "../../../luojian-mcp/src/profiles.mjs";
import type { Actor, ProjectData, Snapshot, Step } from "./types.js";

type Binding = { origin: string; workspaceId: string; actor: Actor };
export type Session = {
  snapshot: Snapshot;
  commit: (steps: Step[], requestId: string, beforeWrite?: () => Promise<void>) => Promise<number>;
};
type Data = Record<string, unknown>;
const allowed = new Set(["page.create", "page.update", "block.add", "block.update", "smartTable.create", "smartTable.edit"]);
const missing = "未找到可信的络简 MCP，请安装官方插件或由本机用户设置 KEEPER_LUOJIAN_MCP 指向其 dist/server.cjs。";
const invalid = "络简 MCP 返回的数据不完整或与目标工程不符，已停止同步。";
const conflict = "络简工程修订已变化，请重新读取并预演。";
const denied = "请先在本机络简 MCP 中以本人身份完成目标工程的编辑授权。";
const uncertain = "未能核实络简写入回执，请先核对工程中的事件记录，避免重复提交。";
const unavailable = "无法连接络简 MCP，请检查本机配置、服务地址和证书。";

// Automatic discovery never searches the tracked project, cwd or PATH. A new
// plugin build can be selected explicitly by the user outside MCP tool inputs.
const releases = new Map([
  ["1.2.6", "5c505e38c1f05bcc20cef829439f3c2ef78f388e4e1afe42e5e628cd1a049e2d"],
  ["1.2.5", "78527942d5dc0aa8bfaeb8ab3b7d9ed014887b215478af8ed2536da19bcf90ea"],
  ["1.2.4", "80dcc4ad2f2a8c2d0c6fbd9094f9b9dd49e58e33d554797411561568efc1180f"],
  ["1.2.3", "e5b10175a6a133540ff6f82e909f9677795792e0930dd0f78fb9bdb179b0a6fa"],
  ["1.2.2", "7ba890bb73e3bbc1c76f4465236dac761bfbe2dcb3eab801801fb46d7ecf787f"],
  ["1.2.1", "80e12c1d764744922b978a0f53cd288a6283acfff95b4ee0d0435d54a5c2cc4a"],
  ["1.2.0", "fd9ef6e408f1351846148d33fa9e29620e3364abe1677f9bef83c5aa3864852a"],
  ["1.1.0", "aaf18a0fdd298ac98515d151fee85b78a75678386973bdf66970973c5ce55549"],
  ["1.0.4", "41a2e891bb9ed601905378c799f75c4a9504c5128fdb56d5640c3c3addb3e22d"],
  ["1.0.3", "3e5f340ac12dca80bfd9f0e664079941d1b52cbd4b1ea02260e1274ae5e151db"]
]);
async function installedEntry(): Promise<string> {
  const selected = process.env.KEEPER_LUOJIAN_MCP;
  const here = dirname(fileURLToPath(import.meta.url));
  const plugin = resolve(here, basename(here) === "dist" ? ".." : "../..");
  // Prefer the paired build in the same marketplace, also in a non-default
  // Codex home. Every auto-discovered bundle still needs a release digest.
  const market = dirname(dirname(plugin));
  const paired = basename(dirname(plugin)) === "project-design-keeper" ? [market] : [];
  const caches = [...new Set([...paired,
    ...["project-design", "aitoolset"].map(id => join(homedir(), ".codex", "plugins", "cache", id))
  ])];
  const candidates =
    selected !== undefined
      ? [selected]
      : [
          ...Array.from(releases.keys()).flatMap(version => caches.map(dir => join(dir, "luojian-mcp", version, "dist", "server.cjs"))),
          resolve(plugin, "../luojian-mcp/dist/server.cjs"),
          resolve(plugin, "../../plugins/luojian-mcp/dist/server.cjs")
        ];
  for (const file of candidates) {
    if (!isAbsolute(file) || basename(file) !== "server.cjs" || basename(dirname(file)) !== "dist") continue;
    try {
      const root = dirname(dirname(file));
      const info = await lstat(file);
      if (
        !info.isFile() ||
        info.size > 16 * 1024 * 1024 ||
        !info.size ||
        (await realpath(file)) !== join(await realpath(root), "dist", "server.cjs")
      )
        continue;
      const manifest = JSON.parse(await readFile(join(root, ".codex-plugin", "plugin.json"), "utf8"));
      if (manifest.name !== "luojian-mcp" || manifest.author?.name !== "EverfIRE") continue;
      if (
        !selected &&
        releases.get(manifest.version) !== createHash("sha256").update(await readFile(file)).digest("hex")
      )
        continue;
      return await realpath(file);
    } catch {
      /* Missing or incomplete plugin. Never spawn a fallback from PATH. */
    }
  }
  throw new Error(missing);
}

function data(value: unknown): Data {
  if (typeof value !== "object" || !value || Array.isArray(value)) throw new Error(invalid);
  return value as Data;
}
function object(text: string): Data {
  try {
    return data(JSON.parse(text));
  } catch {
    throw new Error(invalid);
  }
}
function toolError(value: Data): Error {
  if (value.code === "AI_PREVIEW_REQUIRED") return new Error("请重新读取项目规范并预演，再同步本批记录。");
  if (value.code === "AI_RULE_VIOLATION" || value.code === "AI_RULES_FORBIDDEN")
    return new Error("变更不符合络简项目 AI 写入规则，请核对项目规范、目录、命名、摘要、正文和引用。");
  if (value.code === "EXISTING_TARGET") return new Error("已有同名页面或资料，请核对原件并按 ID 更新。");
  if (value.status === 409 || value.code === "STALE_REVISION") return new Error(conflict);
  if (
    value.status === 401 ||
    value.status === 403 ||
    (typeof value.code === "string" &&
      /^(MCP_LOGIN_|AUTH_|WPS_LOGIN_|JOIN_REQUIRED|NICKNAME_REQUIRED|READ_ONLY)/.test(value.code))
  ) {
    return new Error(denied);
  }
  if (value.status === 400) return new Error("络简拒绝了变更，请核对工程结构与字段设置。");
  return new Error(unavailable);
}

async function invoke(client: Client, name: string, args: Data = {}): Promise<Data> {
  // Neither MCP stderr nor raw errors, browser grant URLs or server-provided
  // text may reach Keeper's logs or tool response.
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 }).catch(() => {
    throw new Error(name === "apply_changes" ? uncertain : unavailable);
  });
  const item = Array.isArray(response.content) && response.content.length === 1 && response.content[0];
  if (item?.type !== "text" || typeof item.text !== "string") throw new Error(invalid);
  if (response.isError && name === "connection") throw new Error(unavailable);
  const value = object(item.text);
  if (response.isError) {
    if (name === "apply_changes" && (typeof value.status !== "number" || value.status >= 500))
      throw new Error(uncertain);
    throw toolError(value);
  }
  return value;
}

async function readProject(
  client: Client,
  projectId: string,
  revision: number,
  resourceCount: unknown
): Promise<ProjectData> {
  // atRevision is a consistency check on the current revision, not history.
  const chunks: string[] = [];
  let offset = 0,
    total: number | undefined,
    envelope: Data;
  for (;;) {
    const page = await invoke(client, "read_project", {
      projectId,
      view: "project",
      length: 40000,
      offset,
      atRevision: revision
    });
    if (page.projectId !== projectId || page.revision !== revision) throw new Error(conflict);
    if (!("jsonChunk" in page) && offset === 0) {
      envelope = page;
      break;
    }
    if (
      page.offset !== offset ||
      typeof page.jsonChunk !== "string" ||
      !page.jsonChunk.length ||
      typeof page.total !== "number" ||
      !Number.isSafeInteger(page.total) ||
      page.total > 32 * 1024 * 1024 ||
      (total !== undefined && total !== page.total) ||
      chunks.length >= 1024
    )
      throw new Error(invalid);
    total = page.total;
    offset += page.jsonChunk.length;
    chunks.push(page.jsonChunk);
    if (offset === total && page.nextOffset === null) {
      envelope = object(chunks.join(""));
      break;
    }
    if (offset >= total || page.nextOffset !== offset) throw new Error(invalid);
  }
  const project = data(envelope.project);
  if (!project.aiRules && envelope.editingGuide) {
    const guide = data(envelope.editingGuide);
    if (guide.aiRules) project.aiRules = guide.aiRules;
  }
  // Compact snapshots of newly created projects may omit the empty collection.
  if (project.resources === undefined && (resourceCount === 0 || resourceCount === undefined)) project.resources = [];
  if (
    envelope.projectId !== projectId ||
    envelope.revision !== revision ||
    project.id !== projectId ||
    project.revision !== revision ||
    typeof project.name !== "string" ||
    !Array.isArray(project.pages) ||
    !Array.isArray(project.resources) ||
    (resourceCount !== undefined && resourceCount !== project.resources.length)
  )
    throw new Error(invalid);
  return project as ProjectData;
}

type Selection = ProfileContext & { identity: string; revision: string; scoped: boolean; check(): Promise<void> };

async function openSession(client: Client, projectId: string, expected?: Binding, selection?: Selection): Promise<Session> {
  const connection = await invoke(client, "connection");
  if (typeof connection.url !== "string" || (connection.projectId && connection.projectId !== projectId))
    throw new Error(invalid);
  if (selection && (selection.scoped || connection.profileRevision !== undefined) &&
      connection.profileRevision !== selection.revision)
    throw Error("络简 MCP 未使用当前配置，请更新插件并检查目标。");
  const origin = connection.url;
  if (expected && origin !== expected.origin) throw new Error("络简服务地址已变化，请重新绑定。");
  const workspaceId = (await invoke(client, "workspace", { pointer: "/workspaceId" })).data;
  if (typeof workspaceId !== "string" || !workspaceId || (expected && workspaceId !== expected.workspaceId)) {
    throw new Error("络简工作空间与绑定不符，请核对服务器。");
  }
  const joined = await invoke(client, "join_project", { projectId });
  if (
    joined.projectId !== projectId ||
    typeof joined.revision !== "number" ||
    !Number.isSafeInteger(joined.revision) ||
    joined.revision < 0
  )
    throw new Error(invalid);
  if (
    joined.role !== "editor" ||
    joined.readOnlyProfile !== false ||
    typeof joined.nickname !== "string" ||
    !joined.nickname.trim() ||
    (joined.authProvider !== undefined && joined.authProvider !== "wps")
  )
    throw new Error(denied);
  // The supported MCP builds do not expose the WPS subject ID in join_project.
  // Never infer a WPS identity from a profile, directory entry or display name.
  const access = data(joined.access);
  if ((access.mode === "wps") !== (joined.authProvider === "wps")) throw new Error(denied);
  const actor: Actor = { nickname: joined.nickname, authProvider: joined.authProvider ?? "local" };
  if (typeof joined.userId === "string" && joined.userId) actor.userId = joined.userId;
  if (
    expected &&
    (actor.authProvider !== expected.actor.authProvider ||
      actor.nickname !== expected.actor.nickname ||
      actor.userId !== expected.actor.userId)
  )
    throw new Error("络简当前身份与绑定不符，请核对账号。");

  const { actions, markdownResources } = await invoke(client, "catalog");
  if (!Array.isArray(actions) || !actions.includes("project.batch")) throw new Error("络简服务不支持批量写入。");
  const revision = joined.revision;
  const project = await readProject(client, projectId, revision, joined.resources);
  let attempted = false;
  return {
    snapshot: { origin, workspaceId, actor, project, ...(markdownResources===true?{markdownResources:true}:{}) },
    async commit(steps, requestId, beforeWrite) {
      if (!expected || attempted) throw new Error("请先确认绑定并重新读取工程。");
      if (
        !steps.length ||
        steps.length > 64 ||
        steps.some((s) => !allowed.has(s.action) || !actions.includes(s.action) ||
          (s.action === "page.update" && (Object.keys(s.args).length !== 2 || typeof s.args.pageId !== "string" ||
            Object.keys(data(s.args.patch)).length !== 1 || typeof data(s.args.patch).summary !== "string")))
      ) {
        throw new Error("络简服务不支持本次开发记录操作。");
      }
      attempted = true;
      const args = {
        projectId,
        requestId,
        expectedRevision: revision,
        action: "project.batch",
        args: { steps: structuredClone(steps) }
      };
      const preview = await invoke(client, "preview_changes", args);
      if (
        preview.projectId !== projectId ||
        preview.requestId !== requestId ||
        preview.dryRun !== true ||
        preview.applied !== false ||
        preview.revision !== revision
      )
        throw new Error(invalid);
      // The agent drafts from this scoped snapshot. Do not commit a batch
      // previewed under different rules, even with the same revision number.
      const rules = preview.editingGuide ? data(preview.editingGuide).aiRules : undefined;
      if (project.aiRules?.instructions || (rules && data(rules).instructions)) {
        if (!isDeepStrictEqual(rules, project.aiRules))
          throw new Error("项目规范与预演不一致，请重新读取规范并核对记录。");
      }
      await beforeWrite?.();
      await selection?.check();
      const receipt = await invoke(client, "apply_changes", args);
      if (
        receipt.projectId !== projectId ||
        receipt.requestId !== requestId ||
        receipt.dryRun !== false ||
        receipt.applied !== true ||
        receipt.revision !== revision + 1
      )
        throw new Error(uncertain);
      return receipt.revision;
    }
  };
}

export async function withLuojian<T>(
  projectId: string,
  expected: Binding | undefined,
  operation: (client: Session) => Promise<T>,
  selection?: Selection
): Promise<T> {
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(projectId)) throw new Error("络简项目编号无效。");
  const file = await installedEntry();
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13))
    throw new Error("本机络简 MCP 需要 Node.js 22.13 或更高版本，建议使用 Node.js 24。");
  const env: Record<string, string> = { LUOJIAN_MCP_BROWSER: "manual", LUOJIAN_KEEPER_PREPARED: "1" };
  if (process.env.LUOJIAN_CONFIG) {
    if (!isAbsolute(process.env.LUOJIAN_CONFIG)) throw new Error("请为络简 MCP 配置文件使用绝对路径。");
    env.LUOJIAN_CONFIG = process.env.LUOJIAN_CONFIG;
  }
  if (selection) {
    if (!env.LUOJIAN_CONFIG) for (const name of profileEnvNames) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    if (selection.root) env.LUOJIAN_CONTEXT_ROOT = selection.root;
    if (selection.sessionId) env.LUOJIAN_CONTEXT_SESSION = selection.sessionId;
    env.LUOJIAN_PROFILE_IDENTITY = selection.identity;
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [file],
    cwd: dirname(dirname(file)),
    stderr: "ignore",
    env
  });
  const client = new Client({ name: "project-design-keeper", version: "1.6.4" });
  try {
    await client.connect(transport, { timeout: 20_000 }).catch(() => {
      throw new Error(unavailable);
    });
    if (client.getServerVersion()?.name !== "luojian-mcp") throw new Error(missing);
    return await operation(await openSession(client, projectId, expected, selection));
  } finally {
    await client.close().catch(() => {});
  }
}
