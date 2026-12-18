import { afterEach, beforeEach, expect, test } from "vitest";
import { join } from "node:path";
import { homedir, tmpdir } from "node:os";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { snapshot, apply } from "./development-fixture.js";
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

async function fixture() {
  const root = join(base, "本地工程");
  await mkdir(join(root, "sub"), { recursive: true });
  const store = developmentStore(join(base, "data"));
  const snap = snapshot();
  let request: Request;
  const control = { error: "", ambiguous: false };
  const online: typeof withLuojian = async (id, bound, op) => {
    if (control.error) throw Error(control.error);
    return op({
      snapshot: structuredClone(snap),
      commit: async (steps) => {
        if (!bound || id !== snap.project.id) throw Error("not bound");
        apply(snap, { steps, reasons: [] });
        if (control.ambiguous) throw Error("lost receipt");
        return snap.project.revision;
      }
    });
  };
  const service = createDevelopment(store, online, {
    open: async (r) => {
      request = r;
      return { status: "awaiting_confirmation", expiresAt: "", message: "test" };
    },
    close() {}
  });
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
  expect(snap.project.pages).toHaveLength(1);
  await open("材质");
  expect(snap.project.resources).toHaveLength(1);
  expect(snap.project.pages).toHaveLength(2);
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
  expect(snap.project.pages).toHaveLength(2);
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
  const page = snap.project.pages[0];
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
