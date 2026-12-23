import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentedPlan } from "../src/development/documented-plan.js";
import { describe, expect, it } from "vitest";
import { assertAutomaticTarget, progressPlan, readContext, setupPlan } from "../src/development/plan.js";
import type { Progress, Target } from "../src/development/types.js";
import { report } from "../src/development/report.js";
import { snapshot, apply } from "./development-fixture.js";

const target: Target = { projectId: "demo", pageId: "feature", resourceId: "tracker", module: "渲染预览" };
const second: Target = { ...target, pageId: "second", module: "材质标注", parentPageId: "feature" };
function event(index: number, patch: Partial<Progress> = {}): Progress {
  return {
    id: "evt-" + index,
    at: new Date(Date.UTC(2026, 10, 9, 16, index)).toISOString(),
    taskId: "TASK-42",
    task: "恢复光照",
    kind: "development",
    summary: "调整光照 " + index,
    details: "调整灯光布局",
    verification: "已在本地检查",
    evidence: ["commit-32"],
    blocker: "",
    next: "真机复核",
    artifacts: [],
    current: "预览状态 " + index,
    ...patch
  };
}

function fixture() {
  const snap = snapshot();
  apply(snap, setupPlan(snap, target));
  const page = snap.project.pages[0];
  const rows = (name: string) =>
    snap.project.resources[0].smartTable.tables.find((item: any) => item.id === name).records;
  const block = (id: string) => page.blocks.find((item: any) => item.id === id);
  function save(item: Progress, binding = target) {
    const plan = progressPlan(snap, binding, item, false);
    apply(snap, plan);
    return plan;
  }
  return { snap, page, rows, block, save };
}

describe("automatic binding targets", () => {
  it("allows fresh creation, member reuse and another feature sharing a renamed tracker", () => {
    expect(() => assertAutomaticTarget(snapshot(), target)).not.toThrow();
    const { snap, save, block } = fixture();
    snap.project.resources[0].name = "团队跟踪";
    block("pdk_manual").content = "保留说明";
    save(event(1));
    snap.actor = { nickname: "成员乙", authProvider: "wps", userId: "b" };
    const before = structuredClone(snap);
    assertAutomaticTarget(snap, target);
    assertAutomaticTarget(snap, second);
    expect(snap).toEqual(before);
    apply(snap, setupPlan(snap, second));
    save(event(2), second);
    assertAutomaticTarget(snap, target);
    assertAutomaticTarget(snap, second);
  });

  it("rejects same names with other IDs before creation or reuse", () => {
    const empty = snapshot();
    empty.project.pages.push({ id: "other", title: " 渲染预览 ", archived: true });
    expect(() => assertAutomaticTarget(empty, target)).toThrow(/同名/);
    empty.project.pages = [];
    empty.project.resources.push({ id: "other", name: "开发跟踪", type: "smartTable" });
    expect(() => assertAutomaticTarget(empty, target)).toThrow(/同名/);
    const { snap } = fixture();
    snap.project.resources[0].name = "团队跟踪";
    snap.project.resources.push({ id: "other", name: "团队跟踪" });
    expect(() => assertAutomaticTarget(snap, target)).toThrow(/同名/);
  });

  it("never takes over an existing page, dangling reference or detached table", () => {
    const { snap, page } = fixture();
    const missingTable = structuredClone(snap);
    missingTable.project.resources = [];
    expect(() => assertAutomaticTarget(missingTable, target)).toThrow();
    const missingPage = structuredClone(snap);
    missingPage.project.pages = [];
    expect(() => assertAutomaticTarget(missingPage, target)).toThrow();
    page.blocks = [];
    expect(() => assertAutomaticTarget(snap, target)).toThrow();
    expect(setupPlan(snap, target).steps).toHaveLength(6);
  });

  it("rejects partial, archived, ambiguous and redirected structures", () => {
    const { snap, save } = fixture();
    save(event(1));
    const edits: ((page: any, tracker: any, tables: any[]) => void)[] = [
      (p) => (p.archived = true),
      (p) => (p.title = "其他模块"),
      (p) => p.blocks.splice(1, 1),
      (p) => (p.blocks[0].content = "自定义标题"),
      (p) => (p.blocks[4].resourceId = "other"),
      (p) => p.blocks.push(p.blocks[3]),
      (p) => p.blocks.push({ id: "extra", type: "smartTable", resourceId: target.resourceId }),
      (_, r) => (r.archived = true),
      (_, r, tables) => tables.pop(),
      (_, r, tables) => tables.push(tables[0]),
      (_, r, tables) => tables[1].fields.pop(),
      (_, r, tables) => tables[0].fields.push(tables[0].fields[0]),
      (_, r, tables) => (tables[1].fields.find((f: any) => f.id === "taskLink").recordLinkSettings.multiple = true),
      (_, r, tables) => (tables[0].records[0].values.pageId = "different"),
      (_, r, tables) => (tables[1].records[0].values.module = "不同")
    ];
    for (const edit of edits) {
      const copy = structuredClone(snap);
      const resource = copy.project.resources[0];
      edit(copy.project.pages[0], resource, resource.smartTable.tables);
      expect(() => assertAutomaticTarget(copy, target), String(edit)).toThrow();
    }
  });

  it("blocks unrelated embeddings and invalid parent paths", () => {
    const { snap, page } = fixture();
    const ref = { id: "outside", type: "smartTable", resourceId: target.resourceId };
    snap.project.pages.push({ id: "other", title: "其他页面", blocks: [ref] });
    expect(() => assertAutomaticTarget(snap, target)).toThrow(/引用/);
    expect(() => assertAutomaticTarget(snap, second)).toThrow(/引用/);
    snap.project.pages.pop();
    expect(() => assertAutomaticTarget(snap, { ...second, parentPageId: "missing" })).toThrow(/上级/);
    page.parentId = page.id;
    expect(() => assertAutomaticTarget(snap, second)).toThrow(/层级/);
    page.archived = true;
    expect(() => assertAutomaticTarget(snap, second)).toThrow(/归档/);
  });
});

describe("development tracking plans", () => {
  it("sets up once, reuses the table for a second module and scopes task codes by page", () => {
    const { snap, save, rows } = fixture();
    expect(setupPlan(snap, target).steps).toEqual([]);
    const other = setupPlan(snap, second);
    expect(other.steps.map((step) => step.action)).toEqual(["page.create"]);
    apply(snap, other);
    expect(snap.project.pages[1].parentId).toBe(target.pageId);
    save(event(1));
    save(event(2), second);
    const [firstTask, secondTask] = rows("tasks");
    expect(firstTask.id).not.toBe(secondTask.id);
    expect(rows("events")[1].values.taskLink).toEqual([secondTask.id]);
    expect(readContext(snap, second)).toMatchObject({
      current: "预览状态 2",
      tasks: [{ taskId: "TASK-42" }],
      events: [{ eventId: "evt-2" }]
    });
    expect(readContext(snap, target, "other")).toMatchObject({ tasks: [], events: [] });
  });

  it("adds only new blocks to an existing page and never replaces human content or notes", () => {
    const snap = snapshot();
    const manual = { id: "original", content: "团队约定", type: "markdown" };
    snap.project.pages.push({ id: target.pageId, title: "历史标题", summary: "人工摘要", blocks: [manual] });
    const plan = setupPlan(snap, target);
    expect(plan.steps.every((s) => !s.action.startsWith("page.") && s.action !== "block.update")).toBe(true);
    apply(snap, plan);
    const page = snap.project.pages[0];
    page.blocks.find((b: any) => b.id === "pdk_manual").content = "禁止覆盖";
    apply(snap, progressPlan(snap, target, event(1), true));
    expect(page).toMatchObject({ title: "历史标题", summary: "人工摘要" });
    expect(page.blocks[0]).toEqual(manual);
    expect(page.blocks.find((b: any) => b.id === "pdk_manual").content).toBe("禁止覆盖");
  });

  it("links outputs to the event and task, deduplicates retries and rejects collisions", () => {
    const { snap, rows, save } = fixture();
    const artifact = { name: "包", reference: "releases/1", version: "v1" };
    const delivery = event(1, { kind: "delivery", artifacts: [artifact, artifact] });
    const before = structuredClone(snap);
    const planned = progressPlan(snap, target, delivery, false);
    expect(snap).toEqual(before);
    expect(save(delivery)).toEqual(planned);
    expect(rows("tasks")[0].values.status).toBe("待验收");
    expect(rows("artifacts")).toHaveLength(1);
    expect(rows("artifacts")[0].values).toMatchObject({
      ...artifact,
      taskLink: [rows("tasks")[0].id],
      eventLink: [rows("events")[0].id],
      actorId: "wang",
      day: "2026-11-10"
    });
    expect(progressPlan(snap, target, delivery, true)).toEqual({ steps: [], reasons: [], duplicate: true });
    expect(progressPlan(snap, target, { ...delivery, at: event(3).at }, false).duplicate).toBe(true);
    expect(() => save({ ...delivery, summary: "另一个事件" })).toThrow(/编号/);
    expect(readContext(snap, target)).toMatchObject({ artifacts: [{ name: "包", version: "v1" }] });
  });

  it("clears blockers, protects accepted tasks and logs late events without reverting the summary", () => {
    const { snap, rows, save, block } = fixture();
    save(event(1, { kind: "blocker" }));
    const task = rows("tasks")[0].values;
    expect(task).toMatchObject({ status: "阻塞中", blocker: "调整光照 1" });
    expect(save(event(3, { kind: "fix" })).reasons).toEqual([]);
    expect(task).toMatchObject({ status: "进行中", blocker: "" });
    save(event(2, { blocker: "已过期" }));
    expect(task.status).toBe("进行中");
    expect(block("pdk_current").content).toBe("预览状态 3");
    save(event(4, { kind: "acceptance" }));
    save(event(5, { kind: "test", current: "" }));
    expect(task).toMatchObject({ status: "已验收", summary: "调整光照 4" });
    expect(rows("events")).toHaveLength(5);
    expect(readContext(snap, target)).toMatchObject({ current: "预览状态 4" });
  });

  it("requires review for another contributor's summary, task fields or manual revisions", () => {
    const { snap, rows, page, block, save } = fixture();
    save(event(1));
    block("pdk_current").content = "人工修订的摘要";
    rows("tasks")[0].values.status = "阻塞中";
    page.updatedBy = "张工";
    snap.actor = { nickname: "小王", authProvider: "wps", userId: "another" };
    const item = event(2, { task: "不应改名" });
    const plan = progressPlan(snap, target, item, false);
    expect(plan.reasons.join(" ")).toMatch(/人工/);
    expect(plan.reasons.join(" ")).toMatch(/其他成员的 AI/);
    expect(plan.reasons.join(" ")).toMatch(/功能页/);
    expect(plan.reasons.join(" ")).toMatch(/负责/);
    const confirmed = progressPlan(snap, target, item, true);
    expect(confirmed.reasons).toEqual(plan.reasons);
    apply(snap, confirmed);
    expect(rows("tasks")[0].values).toMatchObject({ ownerId: "wang", task: "恢复光照" });
    expect(rows("events")[1].values).toMatchObject({ confirmed: true, actorId: "another" });
  });

  it("preserves amended history, allows shared append, and bounds page and readback growth", () => {
    const { snap, page, block, rows, save } = fixture();
    save(event(1));
    const first = block(rows("events")[0].values.historyId);
    first.content = "人工补充";
    snap.actor = { nickname: "小陈", userId: "chen", authProvider: "wps" };
    expect(save(event(2, { taskId: "other", current: "" })).reasons).toEqual([]);
    expect(first.content).toBe("人工补充");
    expect(block(rows("events")[1].values.historyId).content).toContain("小陈");
    for (let i = 3; i <= 15; i++) save(event(i, { taskId: "other", current: "" }));
    expect(page.blocks).toHaveLength(8);
    const context = readContext(snap, target) as { events: unknown[] };
    expect(context.events).toHaveLength(8);
    expect(context.events[0]).toMatchObject({ eventId: "evt-15" });
    block(rows("events")[1].values.historyId).content = "人工段落";
    while (page.blocks.length < 249) page.blocks.push({ id: "human_" + page.blocks.length, type: "markdown" });
    save(event(16, { current: "" }));
    expect(page.blocks).toHaveLength(249);
    expect(rows("events")).toHaveLength(16);
  });

  it("binds a matching manual task by code, keeps its title and owner, and requests review", () => {
    const { snap, rows } = fixture();
    const existing = {
      id: "planned",
      values: { task: "人工标题", owner: "小李", taskId: "TASK-42", module: target.module }
    };
    rows("tasks").push(existing);
    const plan = progressPlan(snap, target, event(1), true);
    expect(plan.reasons.join(" ")).toContain("人工");
    apply(snap, plan);
    expect(rows("tasks")).toHaveLength(1);
    expect(rows("tasks")[0].values).toMatchObject({ task: "人工标题", owner: "小李", pageId: target.pageId });
    expect(rows("events")[0].values.taskLink).toEqual(["planned"]);
  });

  it("rejects incompatible bindings, ambiguous task IDs and unmatched corrections", () => {
    const { snap, rows, page, save } = fixture();
    expect(() => setupPlan(snap, { ...target, projectId: "other" })).toThrow(/工程/);
    expect(() => setupPlan(snap, second)).not.toThrow();
    expect(() => setupPlan(snap, { ...second, parentPageId: "gone" })).toThrow(/上级/);
    expect(() => progressPlan(snap, second, event(1), false)).toThrow(/绑定/);
    save(event(1));
    expect(() => save(event(2, { kind: "correction" }))).toThrow(/原记录/);
    expect(() => save(event(2, { corrects: "missing" }))).toThrow(/原记录/);
    save(event(2, { kind: "correction", corrects: "evt-1" }));
    expect(rows("events")[0].values.summary).toEqual("调整光照 1");
    rows("tasks").push(structuredClone(rows("tasks")[0]));
    expect(() => save(event(3))).toThrow(/重复/);
    page.archived = true;
    expect(() => save(event(3))).toThrow(/归档/);
    page.archived = false;
    snap.project.resources[0].smartTable.tables[0].fields.pop();
    expect(() => save(event(3))).toThrow(/字段/);
  });
});

describe("development history and reporting", () => {
  it("appends corrections to the right task without resetting later blockers, edits or module state", () => {
    const { snap, rows, save, block } = fixture();
    save(event(1, { summary: "早期判断", at: "2026-11-09T15:59:59.000Z" }));
    save(event(2, { kind: "blocker", blocker: "需提供数据" }));
    const oldTask = structuredClone(rows("tasks")[0]);
    save(event(3, { kind: "correction", corrects: "evt-1", summary: "更正早期判断" }));
    expect(rows("tasks")[0]).toEqual(oldTask);
    expect(block("pdk_current").content).toBe("预览状态 2");
    expect(() => save(event(4, { kind: "correction", corrects: "evt-1" }))).toThrow(/已有更正/);
    expect(() => save(event(4, { taskId: "another", kind: "correction", corrects: "evt-3" }))).toThrow(/原记录/);
    save(event(4, { kind: "correction", corrects: "evt-3", summary: "复核后的结论" }));
    expect(report(snap, target, {})).toMatchObject({
      eventCount: 4,
      milestoneCount: 2,
      correctionCount: 2,
      tasks: [{ latestInPeriod: "调整光照 2", currentBlocker: "需提供数据" }]
    });
    const original = report(snap, target, { from: "2026-11-09", to: "2026-11-09" });
    expect(original).toMatchObject({
      eventCount: 1,
      correctionCount: 0,
      tasks: [
        {
          latestInPeriod: "早期判断",
          latestCorrectedSummary: "复核后的结论",
          entries: [{ id: "evt-1", correctedBy: "evt-4" }]
        }
      ]
    });
    expect(save(event(5)).reasons).toEqual([]);
    expect(rows("tasks")[0].values.status).toBe("进行中");
  });

  it("uses relation IDs to avoid matching artifacts and people on editable labels", () => {
    const { snap, rows, save } = fixture();
    apply(snap, setupPlan(snap, second));
    const item = { version: "v1", name: "球体", reference: "preview/scene.png" };
    save(event(1, { artifacts: [item] }));
    snap.actor = { ...snap.actor, userId: "another-wang" };
    save(event(2, { artifacts: [{ ...item, name: "其他模块" }] }), second);
    rows("artifacts")[1].values.eventId = "evt-1";
    expect(() => report(snap, target, { member: "小王" })).toThrow(/账号 ID/);
    expect(report(snap, target, { member: "wang" })).toMatchObject({
      taskCount: 1,
      eventCount: 1,
      tasks: [{ entries: [{ id: "evt-1", artifacts: [item] }] }]
    });
    expect(report(snap, target, { featureOnly: true }).tasks[0].entries[0].artifacts).toEqual([item]);
    expect(readContext(snap, second)).toMatchObject({ artifacts: [] });
    expect(report(snap, target, {})).toMatchObject({ taskCount: 2, eventCount: 2 });
    rows("tasks")[0].values.owner = "已改派";
    snap.actor = { ...snap.actor, userId: "wang" };
    expect(progressPlan(snap, target, event(3), false).reasons.join(" ")).toContain("其他成员负责");
  });

  it("paginates independently of event label changes and retains bounded manual text in context", () => {
    const { snap, rows, save, block } = fixture();
    for (let i = 1; i <= 16; i++) save(event(i));
    rows("events")[0].values.eventId = "evt-16";
    block("pdk_manual").content = "约定".repeat(2000);
    const first = report(snap, target, {});
    expect(first.nextOffset).toBe(15);
    expect(first.tasks[0].entries).toHaveLength(15);
    const last = report(snap, target, { offset: first.nextOffset! });
    expect(last.tasks[0].entries).toHaveLength(1);
    expect(last.tasks[0].entries[0].summary).toBe("调整光照 1");
    expect(last.nextOffset).toBeNull();
    const context = readContext(snap, target) as { manual: string };
    expect(context.manual.startsWith("约定")).toBe(true);
    expect(context.manual.length).toBeLessThanOrEqual(2000);
  });
});

it("compares only effective module snapshots across dates, members and task filters", () => {
  const { snap, save } = fixture();
  apply(snap, setupPlan(snap, second));
  save(event(1, { current: "初版", at: "2026-11-09T15:59:59Z" }));
  save(event(2, { current: "其他模块" }), second);
  save(event(3, { current: "补充文字", kind: "correction", corrects: "evt-1" }));
  save(event(4, { current: "" }));
  snap.actor = { nickname: "小李", authProvider: "wps", userId: "li" };
  save(event(5, { taskId: "T5", current: "实现".repeat(500) }));
  const page = report(snap, target, { from: "2026-11-10", taskId: "T5", member: "li" });
  expect(page.tasks[0].entries[0].implementation).toEqual({
    previousEventId: "evt-1",
    before: "初版",
    after: "实现".repeat(300),
    truncated: true
  });
  const updates = report(snap, target, { featureOnly: true, member: "wang" }).tasks[0].entries;
  expect(updates[0].implementation).toBeUndefined();
  expect(updates[1].implementation).toBeUndefined();
  expect(updates[2].implementation).toMatchObject({ before: null, after: "初版", truncated: false });
});

it("imports only named local documentation before hashing and verifies subsequent writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "keeper-docs-"));
  try {
    await writeFile(join(root, "说明.md"), "# 灯光调整");
    await writeFile(join(root, "code.ts"), "internal source");
    const evidence = ["说明.md","code.ts"];
    const { snap, save } = fixture();
    snap.markdownResources = true;
    const item = event(1, { evidence });
    const plan = await documentedPlan(root, snap, target, item, false);
    expect(plan.reasons).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain("internal source");
    apply(snap, plan);
    const child = snap.project.pages.find(p => p.id.startsWith("lj_source_"));
    expect(child?.markdownFile?.name).toBe("说明.md");
    expect(child?.blocks[0].content).toBe("# 灯光调整");
    expect(JSON.stringify(snap.project.pages)).toContain("[[" + child.id + "|说明.md]]");
    expect((await documentedPlan(root, snap, target, item, false)).duplicate).toBe(true);
    expect(save(event(2)).reasons).toEqual([]);
  } finally { await rm(root, {recursive:true, force:true}); }
});
