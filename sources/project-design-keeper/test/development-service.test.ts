import { afterEach, beforeEach, expect, test } from "vitest";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { snapshot, apply, projectTable } from "./development-fixture.js";
import { createDevelopment, inputs } from "../src/development/service.js";
import { createReview, type Request } from "../src/development/review.js";
import { developmentStore } from "../src/development/state.js";
import { developmentHook } from "../src/development/hooks.js";
import type { withLuojian } from "../src/development/transport.js";

let base: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "keeper-development-")));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const activation = { origin: "https://example.invalid", workspaceId: "workspace", nickname: "小王" };
const easy = async () => ({ easyMode: true, revision: "easy-1" });

async function fixture(readMode?: () => Promise<{ easyMode: boolean; revision: string }>) {
  const root = join(base, "本地工程");
  await mkdir(join(root, "sub"), { recursive: true });
  const store = developmentStore(join(base, "data"));
  const snap = snapshot();
  let request: Request;
  const control = { error: "", ambiguous: false, panels: 0, beforeWrite: () => {}, afterWrite: () => {} };
  const online: typeof withLuojian = async (id, bound, op) => {
    if (control.error) throw Error(control.error);
    return op({
      snapshot: structuredClone(snap),
      commit: async (steps, _requestId, beforeWrite) => {
        if (!bound || id !== snap.project.id) throw Error("not bound");
        control.beforeWrite();
        await beforeWrite?.();
        apply(snap, { steps, reasons: [] });
        control.afterWrite();
        if (control.ambiguous) throw Error("lost receipt");
        return snap.project.revision;
      }
    });
  };
  const service = createDevelopment(
    store,
    online,
    {
      open: async (r) => {
        control.panels++;
        request = r;
        return { status: "awaiting_confirmation", expiresAt: "", message: "test" };
      },
      close() {}
    },
    readMode
  );
  const bind = { root, projectId: "demo", module: "角色模型" };
  const open = async (module = bind.module) => {
    await service.development_bind({ ...bind, module });
    await request.decide(true);
  };
  const record = (turn: string, patch: object = {}, extra: object = {}) =>
    service.development_record(
      inputs.development_record.parse({
        root,
        turn,
        module: bind.module,
        progress: {
          taskId: "A-1",
          task: "主角模型",
          kind: "development",
          summary: "肩部布线调整",
          verification: "本地检查通过",
          evidence: ["preview/V3.png"],
          ...patch
        },
        ...extra
      })
    );
  return { root, snap, store, control, bind, open, record, service, panel: () => request };
}
test("Easy binds once and saves an ordinary milestone once from a nested directory without opening a panel", async () => {
  const { root, bind, service, snap, record, control } = await fixture(easy);
  await expect(service.development_bind(bind)).resolves.toMatchObject({ status: "bound", revision: 1 });
  await service.development_bind(bind);
  expect(snap.project.revision).toBe(1);
  expect(snap.project.pages).toHaveLength(2);
  expect(snap.project.pages[0].title).toBe("研发记录");
  expect(snap.project.pages[1].parentId).toBe(snap.project.pages[0].id);
  expect(snap.project.resources).toHaveLength(1);
  const sub = join(root, "sub");
  await expect(service.development_context({ root: sub })).resolves.toMatchObject({
    root,
    bound: true,
    modules: [{ module: bind.module, projectId: bind.projectId }]
  });
  const saved = await record("ordinary", {}, { root: sub });
  expect(saved).toMatchObject({ status: "saved", revision: 2 });
  await expect(record("ordinary")).resolves.toMatchObject({ status: "saved", revision: 2 });
  await expect(service.development_report({ root: sub })).resolves.toMatchObject({ taskCount: 1, eventCount: 1 });
  expect(snap.project.revision).toBe(2);
  expect(control.panels).toBe(0);
});

test("normal mode skips automatic activation without opening a confirmation panel", async () => {
  const { bind, service, snap, control } = await fixture();
  const input = inputs.development_bind.parse({ ...bind, activation });
  await expect(service.development_bind(input)).resolves.toMatchObject({ status: "skipped" });
  expect(control.panels).toBe(0);
  expect(snap.project.revision).toBe(0);
  await expect(service.development_context({ root: bind.root })).resolves.toMatchObject({ bound: false });
});

test.each([{ origin: "https://other.invalid" }, { workspaceId: "other" }, { nickname: "小李" }])(
  "Easy does not activate a mismatched MCP target %j",
  async (mismatch) => {
    const { bind, service, snap, control } = await fixture(easy);
    const input = inputs.development_bind.parse({ ...bind, activation: { ...activation, ...mismatch } });
    await expect(service.development_bind(input)).rejects.toThrow(/不符/);
    expect(control.panels).toBe(0);
    expect(snap.project.revision).toBe(0);
    await expect(service.development_context({ root: bind.root })).resolves.toMatchObject({ bound: false });
  }
);

test("Easy matches the MCP target, confirms detach and respects the opt-out on subsequent activation", async () => {
  const { bind, service, root, snap, control, panel } = await fixture(easy);
  const input = inputs.development_bind.parse({ ...bind, activation });
  await expect(service.development_bind(input)).resolves.toMatchObject({ status: "bound", revision: 1 });
  expect(control.panels).toBe(0);
  await expect(service.development_bind({ ...bind, detach: true })).resolves.toMatchObject({
    status: "awaiting_confirmation"
  });
  await expect(service.development_context({ root })).resolves.toMatchObject({ bound: true });
  await panel().decide(true);
  await expect(service.development_bind(input)).resolves.toMatchObject({ status: "skipped" });
  await expect(service.development_context({ root })).resolves.toMatchObject({ bound: false });
  expect(control.panels).toBe(1);
  expect(snap.project.revision).toBe(1);
});

test("turning the hook off prevents further automatic writes from an automatically bound directory", async () => {
  let mode = { ...await easy(), hookEnabled: true };
  const { bind, service, snap, record } = await fixture(async () => mode);
  const input = inputs.development_bind.parse({ ...bind, activation });
  await expect(service.development_bind(input)).resolves.toMatchObject({ status: "bound", revision: 1 });
  mode = { easyMode: true, hookEnabled: false, revision: "paused" };
  await expect(service.development_bind(input)).resolves.toMatchObject({ status: "skipped" });
  await expect(record("after-disable")).rejects.toThrow(/后台同步/);
  await expect(service.development_context({ root: bind.root })).resolves.toMatchObject({ paused: true, pending: [] });
  expect(snap.project.revision).toBe(1);
});

test("Easy rechecks the settings revision immediately before committing a new binding", async () => {
  let mode = await easy();
  const { bind, service, snap, control } = await fixture(async () => mode);
  control.beforeWrite = () => {
    mode = { easyMode: true, revision: "changed" };
  };
  await expect(service.development_bind(bind)).rejects.toThrow(/设置已变化/);
  expect(snap.project.revision).toBe(0);
  await expect(service.development_context({ root: bind.root })).resolves.toMatchObject({ bound: false });
});

function events(snap: ReturnType<typeof snapshot>) {
  const tables = snap.project.resources[0].smartTable.tables;
  return tables.find((table: { id: string }) => table.id === "events").records;
}

test("Easy saves own decisions, acceptance and corrections without claiming human confirmation", async () => {
  const { bind, service, snap, root, record, control } = await fixture(easy);
  await service.development_bind(bind);
  const decision = await record("decision", { kind: "decision", summary: "决定采用新拓扑" });
  expect(decision).toMatchObject({ status: "saved", revision: 2 });
  const source = events(snap)[0].values.eventId;
  await expect(record("accepted", { kind: "acceptance", summary: "肩部布线验收通过" })).resolves.toMatchObject({
    status: "saved",
    revision: 3
  });
  await expect(
    record("correct", { kind: "correction", corrects: source, summary: "更正模型版本号" })
  ).resolves.toMatchObject({ status: "saved", revision: 4 });
  expect(events(snap)).toMatchObject([
    { values: { taskId: "A-1", kind: "decision", confirmed: false, summary: "决定采用新拓扑" } },
    { values: { taskId: "A-1", kind: "acceptance", confirmed: false } },
    { values: { taskId: "A-1", kind: "correction", confirmed: false, corrects: source } }
  ]);
  await expect(service.development_context({ root })).resolves.toMatchObject({
    pending: [],
    tasks: [{ status: "已验收" }]
  });
  expect(control.panels).toBe(0);
});

test("Easy blocks credentials and queues sensitive content and explicit review requests", async () => {
  const { bind, service, snap, root, record, control, store, panel } = await fixture(easy);
  await service.development_bind(bind);
  await expect(record("secret", { details: "token=hidden" })).rejects.toThrow(/脱敏/);
  expect((await store.read(root)).pending).toHaveLength(0);
  await expect(record("sensitive", { kind: "decision", details: "客户名单需核验" })).resolves.toMatchObject({
    status: "review_required"
  });
  await expect(record("requested", { kind: "acceptance" }, { needsReview: true })).resolves.toMatchObject({
    status: "review_required"
  });
  await expect(service.development_retry({ root })).resolves.toEqual({ results: [] });
  const queue = (await store.read(root)).pending;
  expect(queue).toHaveLength(2);
  expect(control.panels).toBe(0);
  expect(events(snap)).toHaveLength(0);
  await service.development_review({ root, eventId: queue[0].event.id });
  expect(control.panels).toBe(1);
  expect(snap.project.revision).toBe(1);
  await panel().decide(true);
  expect(events(snap)).toMatchObject([{ values: { confirmed: true, kind: "decision" } }]);
  expect((await store.read(root)).pending).toHaveLength(1);
});

test("Easy cannot silently correct another contributor's record or accept their task", async () => {
  const { bind, service, snap, root, record, control, store } = await fixture(easy);
  await service.development_bind(bind);
  await expect(record("original")).resolves.toMatchObject({ status: "saved" });
  const source = events(snap)[0].values;
  // A different account can share the same display name.
  source.actorId = "another-account";
  const tables = snap.project.resources[0].smartTable.tables;
  tables.find((table: { id: string }) => table.id === "tasks").records[0].values.ownerId = source.actorId;
  const before = structuredClone(snap.project);
  await expect(record("foreign", { kind: "correction", corrects: source.eventId })).resolves.toMatchObject({
    status: "review_required"
  });
  await expect(record("accept", { kind: "acceptance" })).resolves.toMatchObject({ status: "review_required" });
  expect((await store.read(root)).pending).toHaveLength(2);
  await expect(service.development_retry({ root })).resolves.toEqual({ results: [] });
  expect(snap.project).toEqual(before);
  expect(control.panels).toBe(0);
});

test("enabling Easy cannot release a decision already awaiting approval in normal mode", async () => {
  let mode = { easyMode: false, revision: "normal-1" };
  const { open, root, service, snap, record, store } = await fixture(async () => mode);
  await open();
  const submit = () => record("decision", { kind: "decision" });
  await expect(submit()).resolves.toMatchObject({ status: "review_required" });
  const [pending] = (await store.read(root)).pending;
  mode = await easy();
  await expect(service.development_retry({ root })).resolves.toEqual({ results: [] });
  await expect(service.development_retry({ root, eventId: pending.event.id })).resolves.toMatchObject({
    results: [{ status: "review_required" }]
  });
  await expect(submit()).resolves.toMatchObject({ status: "review_required" });
  expect((await store.read(root)).pending).toHaveLength(1);
  expect(snap.project.revision).toBe(1);
});

test("retry applies normal review policy to an offline Easy decision on a manually bound root", async () => {
  let mode = { easyMode: false, revision: "normal-1" };
  const { open, root, service, snap, record, store, control } = await fixture(async () => mode);
  await open();
  mode = await easy();
  control.error = "offline";
  await expect(record("offline", { kind: "decision" })).resolves.toMatchObject({ status: "queued" });
  control.error = "";
  mode = { easyMode: false, revision: "normal-2" };
  await expect(service.development_retry({ root })).resolves.toMatchObject({
    results: [{ status: "review_required" }]
  });
  expect((await store.read(root)).pending).toHaveLength(1);
  await expect(service.development_retry({ root })).resolves.toEqual({ results: [] });
  expect(snap.project.revision).toBe(1);
  expect(events(snap)).toHaveLength(0);
});

test("activation requires approval and captures the target, identity and exact revision", async () => {
  const { service, root, snap, bind, panel, open, record } = await fixture();
  expect(await service.development_context({ root })).toEqual({ bound: false });
  await expect(record("a")).rejects.toThrow(/模块/);
  await service.development_bind(bind);
  expect(snap.project.pages).toHaveLength(0);
  await panel().decide(false);
  expect(snap.project.pages).toHaveLength(0);
  await service.development_bind(bind);
  snap.project.revision++;
  await expect(panel().decide(true)).rejects.toThrow(/变化/);
  await open();
  expect(snap.project.pages).toHaveLength(2);
  await open("材质");
  expect(snap.project.resources).toHaveLength(1);
  expect(snap.project.pages).toHaveLength(3);
  expect(snap.project.pages[2].parentId).toBe(snap.project.pages[1].parentId);
  expect(await service.development_context({ root })).toMatchObject({
    bound: true,
    modules: [{ module: "角色模型" }, { module: "材质" }]
  });
  await expect(service.development_bind({ ...bind, projectId: "another" })).rejects.toThrow(/原绑定/);
  await service.development_bind({ ...bind, detach: true });
  await panel().decide(false);
  await service.development_bind({ ...bind, detach: true });
  await panel().decide(true);
  await expect(record("b")).rejects.toThrow(/指定唯一模块/);
  expect(snap.project.pages).toHaveLength(3);
});
test("hooks add instructions only for bound paths, never echo prompts or transcripts and avoid stop loops", async () => {
  const { store, root, open, record } = await fixture();
  const msg = {
    cwd: join(root, "sub"),
    session_id: "private",
    turn_id: "first",
    prompt: "PRIVATE",
    hook_event_name: "UserPromptSubmit"
  };
  expect(await developmentHook(msg, store)).toEqual({});
  expect(await developmentHook({ ...msg, cwd: homedir() }, store)).toEqual({});
  expect(await developmentHook({ ...msg, cwd: "/" }, store)).toEqual({});
  await open();
  const response = await developmentHook(msg, store);
  const text = response.hookSpecificOutput!.additionalContext;
  expect(text).toContain("development_context");
  expect(text).not.toMatch(/private|PRIVATE/);
  const turn = text.match(/turn 为 (\w+)/)![1];
  const stop = { ...msg, hook_event_name: "Stop", last_assistant_message: "已修复，测试通过。" };
  expect(await developmentHook(stop, store)).toMatchObject({ decision: "block" });
  expect(await developmentHook({ ...stop, stop_hook_active: true }, store)).toEqual({});
  expect(await developmentHook({ ...stop, agent_id: "sub" }, store)).toEqual({});
  expect(await developmentHook({ ...stop, last_assistant_message: "讨论方案" }, store)).toEqual({});
  await record(turn);
  expect(await developmentHook(stop, store)).toEqual({});
});
test("offline queue, unknown receipt, safe retry and reporting by task and real contributor", async () => {
  const { control, open, record, root, service, store } = await fixture();
  await open();
  control.error = "offline";
  const artifact = { name: "肩部", version: "V3", reference: "model/V3.fbx" };
  const create = () => record("abc", { kind: "delivery", artifacts: [artifact], current: "新拓扑" });
  expect(await create()).toMatchObject({ status: "queued" });
  expect(await create()).toMatchObject({ status: "queued" });
  expect((await store.read(root)).pending).toHaveLength(1);
  await expect(record("abc")).rejects.toThrow(/待发/);
  control.error = "";
  control.ambiguous = true;
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "queued" }] });
  control.ambiguous = false;
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "saved", revision: 2 }] });
  expect(await create()).toMatchObject({ status: "saved", revision: 2 });
  await expect(record("abc")).rejects.toThrow(/其他内容/);
  expect(await service.development_context({ root })).toMatchObject({
    pending: [],
    current: "新拓扑",
    tasks: [{ status: "待验收" }]
  });
  expect(await service.development_report({ root, taskId: "A-1", member: "wang" })).toMatchObject({
    taskCount: 1,
    eventCount: 1,
    tasks: [{ owner: "小王", entries: [{ actor: "小王", artifacts: [artifact] }] }]
  });
  expect(await service.development_report({ root, from: "2099-01-01" })).toMatchObject({ eventCount: 0 });
  await expect(service.development_report({ root, from: "2026-12-01", to: "2026-11-01" })).rejects.toThrow(/日期/);
});
test("sensitive, decisions, other authors and acceptance never get approved by retry or a stale review", async () => {
  const { open, record, root, service, snap, panel, store } = await fixture();
  await open();
  for (const details of [
    "token=hidden",
    '{"password":"hidden"}',
    "https://example.invalid/file?signature=hidden",
    "Authorization: Bearer hidden"
  ]) {
    await expect(record("pw", { details })).rejects.toThrow(/脱敏/);
  }
  expect((await store.read(root)).pending).toHaveLength(0);
  await expect(record("f", { kind: "delivery" })).rejects.toThrow(/成果/);
  await expect(record("g", { kind: "correction" })).rejects.toThrow(/引用/);
  for (const [turn, patch] of [
    ["a", { kind: "decision" }],
    ["b", { details: "客户名单需核验" }],
    ["c", { kind: "acceptance" }]
  ] as const) {
    expect(await record(turn, patch)).toMatchObject({ status: "review_required" });
  }
  expect(await record("d", {}, { needsReview: true })).toMatchObject({ status: "review_required" });
  expect(await service.development_retry({ root })).toEqual({ results: [] });
  expect(snap.project.revision).toBe(1);
  const queue = (await store.read(root)).pending;
  const review = (n: number) => service.development_review({ root, eventId: queue[n].event.id });
  await review(0);
  await panel().decide(false);
  expect(snap.project.revision).toBe(1);
  await review(1);
  snap.project.revision++;
  await expect(panel().decide(true)).rejects.toThrow(/变化/);
  await review(2);
  await panel().decide(true);
  expect(await service.development_context({ root })).toMatchObject({ tasks: [{ status: "已验收" }] });
  const page = snap.project.pages[1];
  page.updatedBy = "他人";
  expect(await record("x", { taskId: "A-2", current: "新的实现摘要" })).toMatchObject({ status: "review_required" });
  expect(page.blocks.find((b: any) => b.id === "pdk_current").content).toBe("");
});
test("approval panel rejects foreign, missing and replayed authorization and never returns its private link", async () => {
  let url = new URL("http://example.invalid"),
    calls = 0;
  const review = createReview(async (value) => {
    url = new URL(value);
  });
  const example: Request = {
    title: "测试",
    description: "待处理",
    fields: { title: "<text>" },
    cancel: "取消",
    accept: "确认",
    decide: async () => {
      calls++;
      return "ok";
    }
  };
  try {
    const result = await review.open(example);
    expect(JSON.stringify(result)).not.toContain(url.hash);
    const page = await fetch(url);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await page.text()).not.toContain(url.hash);
    const send = (route: string, origin = url.origin, code = url.hash.slice(1)) =>
      fetch(url.origin + route, { method: "POST", headers: { origin, "X-Keeper-Review": code } });
    expect((await send("/confirm", "http://example.invalid")).status).toBe(403);
    expect((await send("/confirm", url.origin, "")).status).toBe(403);
    expect((await send("/preview")).status).toBe(200);
    expect((await send("/confirm")).status).toBe(200);
    expect(
      await send("/confirm")
        .then((r) => r.status)
        .catch(() => 403)
    ).toBe(403);
    expect(calls).toBe(1);
  } finally {
    review.close();
  }
});
test("storage rejects redirected paths and unbound projects", async () => {
  const { store, root } = await fixture();
  await expect(store.canonical("relative")).rejects.toThrow();
  await expect(store.canonical("/")).rejects.toThrow();
  if (process.platform === "win32") return;
  const other = join(base, "other");
  await mkdir(other);
  await symlink(other, join(base, "data"));
  await expect(store.read(root)).rejects.toThrow();
});

test("subdirectories resolve the nearest binding across recording, report, retry, review and detach", async () => {
  const { open, root, bind, record, control, panel, service } = await fixture();
  await open();
  const sub = join(root, "sub");
  expect(await service.development_context({ root: sub })).toMatchObject({ root, bound: true });
  control.error = "offline";
  expect(await record("ordinary", {}, { root: sub })).toMatchObject({ status: "queued" });
  control.error = "";
  expect(await service.development_retry({ root: sub })).toMatchObject({ results: [{ status: "saved" }] });
  const event = await record("review", { kind: "decision" }, { root: sub });
  expect(event).toMatchObject({ status: "review_required" });
  if (!("eventId" in event)) throw Error("missing event ID");
  await service.development_review({ root: sub, eventId: event.eventId });
  await panel().decide(true);
  expect(await service.development_report({ root: sub })).toMatchObject({ taskCount: 1, eventCount: 2 });
  await service.development_bind({ ...bind, root: sub, detach: true });
  await panel().decide(true);
  expect(await service.development_context({ root })).toMatchObject({ bound: false });
});

test("routes two modules through one declared directory and tracker, reusing existing IDs and receipts", async () => {
  const { service, bind, snap, record, root } = await fixture(easy);
  snap.project.aiRules = {
    version: 1, rootTitles: ["设计", "开发"], requiredPaths: ["设计", "开发/迭代"], maxDepth: 3,
    requireSummary: true, uniqueTitles: true, placements: [
      { kind: "document", path: "开发/迭代", prefix: "记录-" },
      { kind: "resource", path: "开发", prefix: "共享-" },
      { kind: "smartTable", path: "设计", prefix: "专用-" }
    ]
  };
  snap.project.pages.push({ id: "dev", title: "开发", blocks: [] });
  const first = await service.development_bind(bind);
  expect(snap.project.pages).toHaveLength(3);
  const [, folder, page] = snap.project.pages;
  expect(folder).toMatchObject({ parentId: "dev", title: "迭代" });
  expect(page).toMatchObject({ parentId: folder.id, title: "记录-角色模型", summary: expect.stringContaining("角色模型") });
  expect(snap.project.resources[0].name).toBe("共享-开发跟踪");
  await expect(service.development_bind(bind)).resolves.toEqual(first);
  await service.development_bind({ ...bind, module: "材质" });
  expect(snap.project.pages.map(p => p.title)).toEqual(["开发", "迭代", "记录-角色模型", "记录-材质"]);
  expect(snap.project.resources).toHaveLength(1);
  const saved = await record("first");
  await expect(record("second")).resolves.toEqual(saved);
  await expect(record("second")).resolves.toEqual(saved);
  expect(events(snap)).toHaveLength(1);
  await record("third", { summary: "修正模型边缘" });
  expect(events(snap)).toHaveLength(2);
  expect(snap.project.resources[0].smartTable.tables[0].records).toHaveLength(1);
  snap.project.aiRules.placements[0].path = "设计";
  await expect(record("changed", { summary: "材质检查完成" })).resolves.toMatchObject({
    status: "queued", message: expect.stringContaining("项目 AI 写入规则")
  });
  await expect(service.development_context({ root, localOnly: true })).resolves.toMatchObject({ pending: [{ taskId: "A-1" }] });
  expect(snap.project.pages).toHaveLength(4);
});

test("adopts an existing Keeper template at custom IDs but never clones a missing binding", async () => {
  const { service, bind, snap, panel, store, root } = await fixture(easy);
  await service.development_bind({ ...bind, pageId: "existing", resourceId: "shared" });
  await panel().decide(true);
  await store.access(root, async state => { state.bindings = []; }, true);
  await expect(service.development_bind(bind)).resolves.toMatchObject({
    status: "bound", pageId: "existing", resourceId: "shared", revision: 1
  });
  snap.project.pages = [];
  await expect(service.development_bind(bind)).rejects.toThrow(/不存在/);
  expect(snap.project.pages).toHaveLength(0);
});

test("a project rename on a fresh checkout reuses the original join page", async () => {
  const { service, snap, root, store } = await fixture(easy);
  const join = () => service.onJoin(root, {
    projectId: snap.project.id, name: snap.project.name, ...snap.actor, authProvider: "wps", revision: snap.project.revision
  });
  const original = await join();
  await store.access(root, async state => { state.bindings = []; }, true);
  snap.project.name = "改名后的项目";
  expect(await join()).toEqual(original);
  expect(snap.project.pages).toHaveLength(2);
});

test("does not invent a destination or take over an existing human document", async () => {
  const { service, bind, snap } = await fixture(easy);
  snap.project.aiRules = { version: 1, rootTitles: ["甲", "乙"] };
  await expect(service.development_bind(bind)).rejects.toThrow(/多个/);
  snap.project.aiRules = { version: 1, rootTitles: ["甲"], maxDepth: 1 };
  await expect(service.development_bind(bind)).rejects.toThrow(/层级/);
  snap.project.pages.push({ id: "manual", title: bind.module, blocks: [] });
  await expect(service.development_bind(bind)).rejects.toThrow(/同名/);
  expect(snap.project.revision).toBe(0);
});

test("queued evidence retains its original week, generated ID and binding until the project reference is fixed", async () => {
  const { snap, record, root, bind, service, store } = await fixture(easy);
  const table = projectTable(snap, true);
  expect(await service.development_bind(bind)).toMatchObject({ status: "bound", revision: 0, mode: "project", blockers: [{ pageId: "conflict" }] });
  await expect(record("no-source", { evidence: ["暂无"] })).rejects.toThrow("证据");
  await expect(record("raw", { details: "用户：这是聊天原文" })).rejects.toThrow("聊天");
  await expect(record("secret", { knowledge: { impact: "password=top-secret" } })).rejects.toThrow("凭据");
  const queued = await record("first", { taskId: undefined });
  expect(queued).toMatchObject({ status: "queued" });
  const waiting = await store.read(root);
  expect(waiting.pending).toHaveLength(1);
  expect(waiting.pending[0].event.taskId).toMatch(/^TASK-[A-F0-9]+$/);
  expect(table.records).toHaveLength(0);
  await store.access(root, async state => { state.pending[0].event.at = "2027-01-02T10:00:00.000Z"; }, true);
  snap.project.pages.at(-1).archived = true;
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "saved" }] });
  expect(table.records[0].values).toMatchObject({ task: waiting.pending[0].event.taskId, name: "小王", week: "2026-W53" });
  expect(await service.development_retry({ root })).toEqual({ results: [] });
  expect(snap.project.revision).toBe(1);
});

test("a lost custom-table receipt triggers a read-only check and the same content in a new turn reuses the event", async () => {
  const { snap, record, root, bind, service, control } = await fixture(easy);
  const table = projectTable(snap);
  await service.development_bind(bind);
  control.ambiguous = true;
  const queued = await record("one");
  expect(queued).toMatchObject({ status: "queued" });
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "saved", eventId: queued.eventId }] });
  expect(await record("another")).toMatchObject({ status: "saved", eventId: queued.eventId });
  expect(snap.project.revision).toBe(1);
  expect(table.records).toHaveLength(1);
});

test.each([false, true])("only verified read-back completes a weekly sync, reviewed=%s", async reviewed => {
  const { snap, record, root, bind, service, control, panel, store } = await fixture(easy);
  const table = projectTable(snap);
  await service.development_bind(bind);
  let original = "";
  control.afterWrite = () => {
    original = table.records[0].values.result;
    table.records[0].values.result = "被修改";
  };
  const result = await record("check", {}, { needsReview: reviewed });
  if (reviewed) {
    expect(result).toMatchObject({ status: "review_required" });
    await service.development_review({ root, eventId: result.eventId });
    expect(await panel().decide(true)).toContain("未能核实");
  } else expect(result).toMatchObject({ status: "queued" });
  expect((await store.read(root)).receipts).toHaveLength(0);
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "queued" }] });
  expect(snap.project.revision).toBe(1);
  table.records[0].values.result = original;
  expect(await service.development_retry({ root })).toMatchObject({ results: [{ status: "saved" }] });
  expect((await store.read(root)).pending).toHaveLength(0);
  expect(snap.project.revision).toBe(1);
});

test("blocked entries can be discarded with local confirmation without detaching or submitting to another path", async () => {
  const { snap, record, root, bind, service, panel, store } = await fixture(easy);
  projectTable(snap);
  await service.development_bind(bind);
  const result = await record("bad", { knowledge: { title: "未指定目录" } });
  expect(result.status).toBe("queued");
  await service.development_review({ root, eventId: result.eventId });
  expect(panel().cancel).toContain("本地");
  await panel().decide(false);
  expect((await store.read(root)).pending).toHaveLength(0);
  expect(snap.project.revision).toBe(0);
  expect(await record("good", { knowledge: { system: "动画", title: "角色模型混合" } })).toMatchObject({ status: "saved" });
});

test("omitting an ID reuses the owner's unique existing task title and never guesses between two codes", async () => {
  const { snap, record, bind, service } = await fixture(easy);
  const table = projectTable(snap);
  await service.development_bind(bind);
  await record("one");
  expect(await record("two", { taskId: undefined, summary: "等待实机复核" })).toMatchObject({ status: "saved" });
  expect(table.records).toHaveLength(1);
  expect(table.records[0].values.task).toBe("A-1");
  const duplicate = structuredClone(table.records[0]);
  duplicate.id = "another";
  duplicate.values.task = "OTHER";
  duplicate.values.key = duplicate.values.key.replace("A-1", "OTHER");
  table.records.push(duplicate);
  await expect(record("three", { taskId: undefined })).rejects.toThrow("同名任务");
});
