import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply, snapshot, projectTable } from "./development-fixture.js";
import { developmentHook } from "../src/development/hooks.js";
import { createDevelopment } from "../src/development/service.js";
import { developmentStore, hash } from "../src/development/state.js";
import type { withLuojian } from "../src/development/transport.js";

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "keeper-activation-")));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const secret = "private-fixture-payload";
const message = (value: object) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const turn = hash(["session", "turn"]).slice(0, 24);

async function fixture(local = false) {
  const root = join(base, "work");
  const child = join(root, "src");
  await mkdir(child, { recursive: true });
  const store = developmentStore(join(base, "data"));
  const snap = snapshot();
  // Luojian MCP 1.0.4 returns nickname without a WPS subject ID. Local joins
  // omit authProvider. The fixture's default actor includes an ID, so remove it.
  snap.actor = { nickname: "小王", authProvider: local ? "local" : "wps" };
  const joined = {
    projectId: snap.project.id,
    name: snap.project.name,
    revision: 0,
    updatedAt: "2026-12-17T00:00:00.000Z",
    pages: 0, resources: 0, documents: 0,
    nickname: snap.actor.nickname,
    role: "editor",
    access: { mode: local ? "protected" : "wps" },
    ...(!local && { authProvider: "wps" }),
    readOnlyProfile: false
  };
  const input = {
    hook_event_name: "PostToolUse",
    tool_name: "mcp__luojian__join_project",
    tool_input: { projectId: joined.projectId },
    tool_response: message(joined),
    session_id: "session", turn_id: "turn", cwd: root
  };
  const policy = { easyMode: false, hookEnabled: true, revision: "normal" };
  const readMode = async () => ({ ...policy });
  const attempts: string[] = [];
  const online: typeof withLuojian = async (id, bound, op) => {
    attempts.push(id);
    return op({
      snapshot: structuredClone(snap),
      commit: async (steps, _requestId, beforeWrite) => {
        if (!bound || id !== snap.project.id) throw Error(secret);
        await beforeWrite?.();
        apply(snap, { steps, reasons: [] });
        return snap.project.revision;
      }
    });
  };
  const run = (patch: object = {}) => developmentHook({ ...input, ...patch }, store, readMode, online);
  return { root, child, snap, store, joined, run, readMode, online, attempts, policy };
}

test.each([true, false])("an editor join activates once and returns only guidance (local=%s)", async (local) => {
  const { run, root, store, joined, snap, attempts } = await fixture(local);
  const result = await run({ tool_response: { ...message({ ...joined, extra: secret }), isError: false } });
  expect(result).toMatchObject({
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: expect.stringContaining(turn) }
  });
  for (const text of [secret, joined.name, joined.nickname, root]) expect(JSON.stringify(result)).not.toContain(text);
  expect((await store.read(root)).bindings).toMatchObject([
    { projectId: "demo", automatic: true, actor: snap.actor }
  ]);
  expect(snap.project.pages).toHaveLength(2);
  expect(snap.project.pages[1].parentId).toBe(snap.project.pages[0].id);
  expect(snap.project.resources).toHaveLength(1);
  attempts.length = 0;
  expect(await run()).toEqual({});
  expect(attempts).toEqual([]);
  expect(snap.project.revision).toBe(1);
});

test("failed, pending, reader, ambiguous and subagent joins cannot initiate a connection", async () => {
  const { run, joined, attempts, store, root, snap } = await fixture();
  const valid = message(joined);
  for (const patch of [
    { agent_id: "worker" },
    { tool_name: "mcp__other__join_project" },
    { tool_name: "mcp__luojian__workspace" },
    { tool_input: {} },
    { tool_input: { projectId: "different" } },
    { tool_input: { projectId: joined.projectId, projectIds: ["other"] } },
    { tool_response: { ...valid, isError: true } },
    { tool_response: message({ code: "MCP_LOGIN_PENDING", loginUrl: "https://example.invalid/#" + secret }) },
    { tool_response: { content: [...valid.content, ...valid.content] } },
    { tool_response: { content: [{ type: "text", text: "{" }] } },
    { tool_response: message({ ...joined, role: "reader" }) },
    { tool_response: message({ ...joined, role: "server-checked" }) },
    { tool_response: message({ ...joined, readOnlyProfile: true }) },
    { tool_response: message({ ...joined, readOnlyProfile: undefined }) },
    { tool_response: message({ ...joined, authProvider: undefined }) },
    { tool_response: message({ ...joined, authProvider: undefined, access: { mode: "unknown" } }) },
    { tool_response: message({ ...joined, access: { mode: "open" } }) },
    { tool_response: message({ ...joined, projectId: undefined }) }
  ]) expect(await run(patch)).toEqual({});
  expect(attempts).toEqual([]);
  expect(await store.find(root)).toBeUndefined();
  expect(snap.project.revision).toBe(0);
});

test("a different identity, project name or impossible revision never binds or echoes response data", async () => {
  const { joined, snap, run, store, root } = await fixture();
  for (const patch of [{ nickname: secret }, { name: secret }, { revision: 10 }, { userId: secret }]) {
    const result = await run({ tool_response: message({ ...joined, ...patch }) });
    expect(result).toMatchObject({ systemMessage: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(await store.find(root)).toBeUndefined();
    expect(snap.project.revision).toBe(0);
  }
});

test("a prior explicit binding wins across subdirectories and other project joins", async () => {
  const { store, online, readMode, root, child, snap, run, joined, attempts, policy } = await fixture();
  policy.easyMode = true;
  const keeper = createDevelopment(store, online, {
    async open() { throw Error("unexpected confirmation"); },
    close() {}
  }, readMode);
  try {
    await keeper.development_bind({ root, projectId: "demo", module: "已有模块" });
    const before = await store.read(root);
    attempts.length = 0;
    for (const projectId of ["demo", "other"]) {
      expect(await run({
        cwd: child, tool_input: { projectId }, tool_response: message({ ...joined, projectId })
      })).toEqual({});
    }
    expect(await store.find(child)).toBe(root);
    expect(await store.read(root)).toEqual(before);
    expect(attempts).toEqual([]);
    expect(snap.project.revision).toBe(1);
  } finally { keeper.close(); }
});

test.each(["file", "directory"])("a nested repository uses its own project (.git %s)", async (kind) => {
  const { store, run, child, root, joined, snap } = await fixture();
  await run();
  expect(await store.find(child)).toBe(root);
  const git = join(child, ".git");
  if (kind === "file") await writeFile(git, "gitdir: ../.git/worktrees/fixture");
  else await mkdir(git);
  const deep = join(child, "lib");
  await mkdir(deep);
  expect(await store.find(deep)).toBeUndefined();
  expect(await run({ cwd: deep, hook_event_name: "UserPromptSubmit" })).toEqual({});
  snap.project = { ...snapshot().project, id: "other", name: "第二工程" };
  await run({
    cwd: child,
    tool_input: { projectId: "other" },
    tool_response: message({ ...joined, projectId: "other", name: snap.project.name })
  });
  expect(await store.find(deep)).toBe(child);
  expect((await store.read(child)).bindings.map(b => b.projectId)).toEqual(["other"]);
  expect((await store.read(root)).bindings.map(b => b.projectId)).toEqual(["demo"]);
});

test("disabling the hook suppresses initial activation and pauses existing automatic guidance", async () => {
  const { run, policy, attempts, root, store } = await fixture();
  policy.hookEnabled = false;
  expect(await run()).toEqual({});
  expect(await store.find(root)).toBeUndefined();
  expect(attempts).toEqual([]);
  policy.hookEnabled = true;
  await run();
  expect(await store.find(root)).toBe(root);
  policy.hookEnabled = false;
  expect(await run({ hook_event_name: "UserPromptSubmit" })).toEqual({});
  expect(await run({ hook_event_name: "Stop", last_assistant_message: "已完成" })).toEqual({});
});

test("detach persists across a later editor join even in a descendant", async () => {
  const { store, run, root, child, online, readMode, attempts } = await fixture();
  await run();
  const [binding] = (await store.read(root)).bindings;
  const keeper = createDevelopment(store, online, {
    async open(request) {
      await request.decide(true);
      return { status: "awaiting_confirmation", expiresAt: "", message: "fixture" };
    },
    close() {}
  }, readMode);
  try {
    await keeper.development_bind({ root, module: binding.module, projectId: binding.projectId, detach: true });
    attempts.length = 0;
    expect(await run({ cwd: child })).toEqual({});
    expect(await run()).toEqual({});
    expect(attempts).toEqual([]);
    expect(await store.read(root)).toMatchObject({ autoBindDisabled: true, bindings: [] });
  } finally { keeper.close(); }
});

test("prompt and Stop share an opaque turn; no transcript, repeated Stop or duplicate reminder", async () => {
  const { run, child, root, store, attempts } = await fixture();
  await run();
  attempts.length = 0;
  const prompt = await run({ cwd: child, hook_event_name: "UserPromptSubmit", prompt: secret, transcript_path: secret });
  expect(prompt.hookSpecificOutput?.additionalContext).toContain(turn);
  expect(JSON.stringify(prompt)).not.toContain(secret);
  const stop = { cwd: child, hook_event_name: "Stop", last_assistant_message: "已修复 " + secret };
  const reminder = await run(stop);
  expect(reminder).toMatchObject({ decision: "block", reason: expect.stringContaining(turn) });
  expect(JSON.stringify(reminder)).not.toContain(secret);
  expect(await run({ ...stop, stop_hook_active: true })).toEqual({});
  expect(await run({ ...stop, turn_id: undefined })).toEqual({});
  expect(await run({ ...stop, last_assistant_message: "只是答疑" })).toEqual({});
  await store.access(root, async state => {
    state.receipts.push({ turn, key: state.bindings[0].key, id: "event", result: "saved", revision: 2, contentHash: "h" });
  }, true);
  expect(await run(stop)).toEqual({});
  expect(attempts).toEqual([]);
});

test("a successful WPS hook binds an existing table locally despite an invalid secondary reference", async () => {
  const { snap, root, run, store, attempts, online, readMode } = await fixture();
  projectTable(snap, true);
  snap.project.pages.at(-1).title = secret;
  const guidance = JSON.stringify(await run());
  expect(guidance).toContain("复用项目任务表");
  expect(guidance).toContain("记录将暂存");
  expect(guidance).not.toContain(secret);
  expect(attempts).toHaveLength(2);
  const keeper = createDevelopment(store, online, undefined, readMode);
  expect(await keeper.development_context({ root, localOnly: true })).toMatchObject({
    bound: true, modules: [{ mode: "project", pageId: "index_page", automatic: true }]
  });
  expect(await keeper.development_context({ root })).toMatchObject({ blockers: [{ pageId: "conflict" }] });
  expect(snap.project.revision).toBe(0);
  expect(await run()).toEqual({});
  keeper.close();
});
