import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentedPlan } from "../src/development/documented-plan.js";
import { describe, expect, it } from "vitest";
import { snapshot, projectTable, apply } from "./development-fixture.js";
import { assertAutomaticTarget, resolveTarget, setupPlan, progressPlan, readContext } from "../src/development/plan.js";
import { report } from "../src/development/report.js";
import { calendar, trackerData } from "../src/development/tracker.js";
import { verifyProgress } from "../src/development/tracker-plan.js";
import type { Progress } from "../src/development/types.js";

const defaults = { projectId: "demo", pageId: "pdk_feature_new", resourceId: "pdk_development", module: "测试 研发记录" };
function fixture(conflict = false) {
  const snap = snapshot();
  const table = projectTable(snap, conflict);
  const bind = (options = {}) => resolveTarget(snap, defaults, { bound: false, joined: true, ...options });
  const target = bind();
  const plan = (patch: Partial<Progress> = {}) => progressPlan(snap, target, milestone(patch), false);
  const save = (patch: Partial<Progress> = {}) => {
    const next = plan(patch);
    if (!next.duplicate) {
      apply(snap, next);
      verifyProgress(snap, target, next.proof!, snap.project.revision);
    }
    return next;
  };
  return { snap, table, bind, target, plan, save, project: snap.project };
}
function milestone(patch: Partial<Progress> = {}): Progress {
  return { id: "evt_1", at: "2026-12-21T00:00:00.000Z", taskId: "FIRE-1", task: "开火动画",
    kind: "development", summary: "接入动画混合", details: "修改动画层", evidence: ["src/mix.ts"],
    verification: "单测通过，尚未联调", next: "实机验证", current: "支持连续开火", blocker: "", artifacts: [], ...patch };
}
const knowledge = { system: "动画", title: "开火事件", rationale: "保持动作连续", impact: "适用于上层动作" };
const existing = { id: "manual_id", values: {
  name: "小王", week: "2026-W52", task: "FIRE-1", key: "小王 | 2026-W52 | FIRE-1", title: "原任务",
  extra: "保留", result: "旧结论", status: "已实现，待验证", next: "实机验证", knowledge: ["original"]
} };

describe("binding an existing native task table", () => {
  it("discovers a typed table before proposing any of nine document routes and reports invalid aliases", () => {
    const { snap, target, project, plan, save } = fixture(true);
    const before = structuredClone(project);
    assertAutomaticTarget(snap, target);
    expect(setupPlan(snap, target).steps).toEqual([]);
    expect(readContext(snap, target)).toMatchObject({ mode: "project", tableId: "knowledge_tasks",
      pageId: "index_page", fields: { owner: "name", taskId: "task", task: "title" },
      blockers: [{ pageId: "conflict", issues: ["缺少摘要", "目录或前缀与项目规则冲突"] }] });
    expect(() => plan()).toThrow("引用页");
    expect(project).toEqual(before);
    project.pages.at(-1).archived = true;
    const steps = save().steps;
    expect(steps.filter(s => s.action.endsWith("create"))).toHaveLength(0);
    expect(project.resources[0].smartTable.tables).toHaveLength(1);
  });
  it("rejects partial mappings, duplicate columns, schema drift, project ambiguity and unsafe declarations", () => {
    const { project, table, bind, target } = fixture();
    const first = table.fields[0];
    first.type = "number";
    expect(() => bind({ resourceId: "weekly" })).toThrow("字段");
    first.type = "text";
    table.fields.push({ ...first, id: "other" });
    expect(() => bind()).toThrow("字段");
    table.fields.pop();
    project.resources[0].smartTable.tables.push({ ...table, id: "other" });
    expect(() => bind()).toThrow("多个");
    project.aiRules.instructions = 'Keeper: {"version":1,"tableId":"knowledge_tasks","url":"https://invalid"}';
    expect(() => bind()).toThrow("声明");
    project.aiRules.instructions = 'Keeper: {"version":1,"tableId":"knowledge_tasks"}';
    expect(bind().tracker?.tableId).toBe("knowledge_tasks");
    expect(() => trackerData(project, target)).toThrow("已变化");
  });
  it("honors project-declared IDs, keys, status options and system assignment even with custom column names", () => {
    const { snap, table, project, bind } = fixture();
    table.fields[0].title = "开发署名";
    Object.assign(table.fields.find(f => f.id === "status")!, { type: "select", options: ["处理", "暂停", "交付", "验收"] });
    project.aiRules.instructions = "Keeper：" + JSON.stringify({ version: 1, tableId: table.id,
      fields: { owner: "name" }, key: ["taskId", "owner"], separator: "/",
      statuses: { active: "处理", blocked: "暂停", delivered: "交付", accepted: "验收" },
      routes: [{ system: "武器", directory: ["动画", "事件与混合"], prefix: "方案-" }] });
    const target = bind();
    const first = milestone({ knowledge: { ...knowledge, system: "武器" } });
    apply(snap, progressPlan(snap, target, first, false));
    expect(table.records[0].values).toMatchObject({ key: "FIRE-1/小王", status: "处理" });
    const second = milestone({ id: "evt_2", kind: "blocker", blocker: "依赖资源", at: "2027-01-06T10:00:00.000Z" });
    apply(snap, progressPlan(snap, target, second, false));
    expect(table.records).toHaveLength(1);
    expect(table.records[0].values.status).toBe("暂停");
    expect(() => progressPlan(snap, target, { ...first, id: "bad", at: second.at, knowledge }, false)).toThrow("归属");
  });
  it("keeps the original template for unrelated projects, refuses manual table takeover", () => {
    const snap = snapshot();
    snap.project.resources.push({ id: "other", type: "smartTable", name: "资源清单",
      smartTable: { tables: [{ id: "assets", title: "素材", fields: [], records: [] }] } });
    const options = { joined: false, bound: false };
    const target = resolveTarget(snap, defaults, options);
    expect(target.tracker).toBeUndefined();
    expect(setupPlan(snap, target).steps.map(s => s.action)).toContain("smartTable.create");
    expect(() => resolveTarget(snap, defaults, { ...options, resourceId: "other" })).toThrow("非 Keeper");
  });
});

describe("project task lifecycle", () => {
  it("reuses old row and human page IDs, appends evidence, maintains both ancestor chains and keeps knowledge across weeks", () => {
    const { snap, project, table, save, plan, target } = fixture();
    const original = { id: "original", title: "方案-开火事件", parentId: "mix", summary: "人工说明",
      blocks: [{ id: "manual", type: "markdown", content: "原有正文" }] };
    project.pages.push(original);
    table.records.push(structuredClone(existing));
    const first = save({ knowledge, criteria: "无跳帧" });
    expect(first.reasons).toContain("任务标题与已有记录不一致");
    expect(first.steps.filter(s => s.action === "page.update")).toHaveLength(5);
    const row = table.records[0];
    expect(row).toMatchObject({ id: "manual_id", values: { ...existing.values, result: expect.stringMatching(/^旧结论\n\n.*开火动画/) } });
    expect(original.summary.startsWith("人工说明\n")).toBe(true);
    expect(original.blocks).toHaveLength(3);
    expect(original.blocks[0].content).toBe("原有正文");
    expect(original.blocks[1].content).toContain("knowledge_tasks / manual_id");
    expect(original.blocks[2]).toMatchObject({ type: "pageLink", pageId: "index_page" });
    expect(plan({ knowledge, criteria: "无跳帧", id: "another" })).toMatchObject({ duplicateOf: "evt_1", steps: [] });
    expect(() => plan({ summary: "冲突内容" })).toThrow("事件 ID");
    save({ id: "evt_2", summary: "修复首帧抖动\\n复测", current: "", verification: "通过", at: "2026-12-21T11:00:00.000Z" });
    expect(original.blocks[1].content).toContain("保持动作连续");
    expect(original.blocks[1].content).toContain("支持连续开火");
    expect(table.records).toHaveLength(1);
    for (const id of ["anim", "mix", "common", "management"]) {
      const page = project.pages.find(p => p.id === id);
      expect(page.blocks).toHaveLength(1);
      expect(page.blocks[0].content).not.toContain("\\n");
      expect(page.blocks[0].content).toContain("\n\n## 最近变更\n\n");
      expect(page.blocks[0].content).toContain("[[");
      expect(page.summary).toContain("修复首帧抖动");
    }
    save({ id: "evt_3", at: "2026-12-27T16:00:00.000Z", kind: "blocker", blocker: "待实机" });
    expect(table.records).toHaveLength(2);
    expect(table.records[1].values).toMatchObject({ week: "2026-W53", status: "阻塞中", knowledge: ["original"] });
    expect(original.blocks[1].content).toContain("2026-W52");
    expect(original.blocks[1].content).toContain("2026-W53");
    expect(original.blocks).toHaveLength(3);
    expect(report(snap, target, { from: "2026-12-21", to: "2026-12-27", member: "小王" })).toMatchObject({
      eventCount: 2, taskCount: 1, tasks: [{ undatedResult: "旧结论", datePrecision: "week" }]
    });
    expect(readContext(snap, target, "FIRE-1")).toMatchObject({ taskCount: 2, events: [{ eventId: "evt_3" }, {}, {}] });
  });
  it("stops on ambiguous placement, inconsistent IDs, forbidden paths and conflicting aliases", () => {
    const { plan, table, project } = fixture();
    expect(() => plan({ knowledge: { title: "开火" } })).toThrow("多个");
    expect(() => plan({ knowledge: { directory: ["工作记录", "周报"] } })).toThrow("周期");
    expect(() => plan({ knowledge: { ...knowledge, directory: ["公共系统", "接口"] } })).toThrow("不一致");
    table.records.push(structuredClone(existing));
    expect(() => plan()).toThrow("知识页");
    table.records.push(structuredClone(existing));
    expect(() => plan()).toThrow("重复");
    table.records.pop();
    table.records[0].values.key = "小王 | 2026-W52 | DIFF";
    expect(() => plan()).toThrow("唯一键");
    expect(project.revision).toBe(0);
  });
  it("keeps genuine delivery and correction evidence apart from current state and enforces read-back", () => {
    const { snap, target, table, save, plan, project } = fixture();
    const delivery = { kind: "delivery" as const, artifacts: [{ name: "动画", version: "v2", reference: "assets/anim" }] };
    const first = save({ ...delivery, knowledge });
    expect(table.records[0].values.status).toBe("待验收");
    const parent = project.pages.find(p => p.id === "mix");
    parent.blocks[0].content += "手动补充";
    expect(() => verifyProgress(snap, target, first.proof!, 1)).toThrow("回读");
    expect(plan({ id: "evt_changed", summary: "新结果" }).reasons.join(" ")).toContain("人工");
    const next = { id: "evt_2", kind: "correction" as const, corrects: "evt_1", summary: "修订交付说明", at: "2027-01-08T08:00:00.000Z" };
    save(next);
    expect(table.records).toHaveLength(1);
    expect(table.records[0].values.status).toBe("待验收");
    expect(() => plan({ ...next, id: "correction2" })).toThrow("已有更正");
    expect(report(snap, target, { to: "2026-12-31" })).toMatchObject({
      milestoneCount: 1, correctionCount: 0, tasks: [{ latestCorrectedSummary: "修订交付说明",
        entries: [{ artifacts: "动画 v2 assets/anim", correctedBy: "evt_2" }] }]
    });
    expect(() => plan({ id: "evt_bad", status: "已验收" })).toThrow("验收");
  });
  it("uses Shanghai civil dates and ISO week years including week 53", () => {
    expect(calendar("2027-01-03T15:59:59Z")).toEqual({ day: "2027-01-03", week: "2026-W53", weekMonth: "2026-12" });
    expect(calendar("2027-01-03T16:00:00Z")).toEqual({ day: "2027-01-04", week: "2027-W01", weekMonth: "2027-01" });
  });
});

it("keeps other linked knowledge pages and requests review before adding only the missing backlink", () => {
  const { project, table, save, plan } = fixture();
  for (const id of ["original", "extra"]) project.pages.push({
    id, title: "方案-" + id, parentId: "mix", summary: id,
    blocks: [{ id: "human", type: "markdown", content: "保留人工正文" }]
  });
  const row = structuredClone(existing);
  row.values.knowledge.push("extra");
  table.records.push(row);
  expect(() => plan()).toThrow("多个知识页");
  const first = save({ task: "原任务", knowledge: { pageId: "original" } });
  expect(first.reasons).toContain("为其他关联知识页补充任务反链");
  expect(row.values.knowledge).toEqual(["original", "extra"]);
  const secondary = project.pages.find(p => p.id === "extra");
  expect(secondary.blocks.map((b: any) => b.content).join("")).toContain("保留人工正文");
  expect(secondary.blocks.map((b: any) => b.content).join("")).not.toContain("支持连续开火");
  const before = structuredClone(secondary);
  save({ task: "原任务", knowledge: { pageId: "original" }, id: "evt2", summary: "补充验证结论" });
  expect(secondary).toEqual(before);
});

it("stages missing ancestors once, shares rollups and refuses archived lookalikes or protected metadata", () => {
  const { project, plan, save, snap, target } = fixture();
  const k = { title: "调用约定", directory: ["公共系统", "接口"] };
  const result = save({ knowledge: k });
  expect(result.steps.filter(s => s.action === "page.create")).toHaveLength(2);
  expect(result.steps.filter(s => s.action === "page.update" && s.args.pageId === "common")).toHaveLength(1);
  expect(project.pages.find(p => p.title === "接口").blocks[0].content).toContain("子页面");
  const page = project.pages.find(p => p.title === "接口-调用约定");
  expect(page.summary).toContain("开火动画");
  page.archived = true;
  expect(() => plan({ id: "e2", summary: "更新调用方式", knowledge: k })).toThrow("归档");
  expect(() => verifyProgress(snap, target, result.proof!, 1)).toThrow("回读");
});

it("does not silently overwrite another contributor or manually edited evidence", () => {
  const { snap, table, plan, save, target } = fixture();
  save({ knowledge });
  snap.actor.userId = "another";
  const next = { id: "e2", at: "2026-12-22T00:00:00.000Z", summary: "核实反馈结论" };
  expect(plan(next).reasons.join(" ")).toContain("其他成员");
  table.records[0].values.result = table.records[0].values.result.replace("单测通过", "未执行");
  expect(() => plan(next)).toThrow("记录已改变");
  expect(report(snap, target, {})).toMatchObject({ damagedCount: 1, eventCount: 0 });
});

it("paginates by task and separates weekly or unknown dates from verified natural-day events", () => {
  const { table, snap, target } = fixture();
  for (let i = 0; i < 14; ++i) {
    const week = i === 0 ? "" : "2026-W53";
    table.records.push({ id: "row_" + i, values: { name: "小王", task: "A" + i, week, result: "历史周报", key: week && "小王 | " + week + " | A" + i } });
  }
  const first = report(snap, target, { from: "2027-01-01", to: "2027-01-03" });
  expect(first).toMatchObject({ nextOffset: 12, unknownDateCount: 1, eventCount: 0, taskCount: 13 });
  const second = report(snap, target, { from: "2027-01-01", to: "2027-01-03", offset: first.nextOffset! });
  expect(second).toMatchObject({ nextOffset: null, tasks: [{ weekMonth: "2026-12", datePrecision: "week" }] });
  expect(report(snap, target, { from: "2027-01-04" })).toMatchObject({ taskCount: 0 });
  expect(report(snap, target, { member: "其他人" })).toMatchObject({ taskCount: 0 });
});

it("flags a pre-existing knowledge page outside the declared system paths before any write", () => {
  const { snap, project, table, target, plan } = fixture();
  project.pages.push({ id: "architecture", parentId: "common", title: "架构", blocks: [] },
    { id: "original", parentId: "architecture", title: "架构-步态解算", summary: "原始设计", blocks: [] });
  table.records.push(structuredClone(existing));
  const context = readContext(snap, target, "FIRE-1");
  expect(context).toMatchObject({ tasks: [{ pages: [{ pageId: "original", issue: expect.stringContaining("冲突") }] }] });
  expect(JSON.stringify(context)).not.toContain("工作记录/周报");
  expect(() => plan()).toThrow("项目 AI 写入规则");
  expect(project.revision).toBe(0);
});

it("imports only named local documentation before hashing and verifies subsequent writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "keeper-docs-"));
  try {
    await writeFile(join(root, "说明.md"), "# 灯光调整");
    await writeFile(join(root, "code.ts"), "internal source");
    const evidence = ["说明.md","code.ts"];
    const { snap, target, save } = fixture();
    const item = milestone({ knowledge, evidence });
    const plan = await documentedPlan(root, snap, target, item, false);
    expect(plan.reasons).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain("internal source");
    apply(snap, plan);
    const child = snap.project.pages.find(p => p.id.startsWith("lj_source_"));
    expect(child?.blocks[0].content).toBe("# 灯光调整");
    expect(JSON.stringify(snap.project.pages)).toContain("[[" + child.id + "|说明.md]]");
    expect((await documentedPlan(root, snap, target, item, false)).duplicate).toBe(true);
    verifyProgress(snap, target, plan.proof!, snap.project.revision);
    expect(save({ id:"evt_2", at:"2026-12-21T01:00:00.000Z", summary:"修订动画", knowledge }).reasons).toEqual([]);
  } finally { await rm(root, {recursive:true, force:true}); }
});
