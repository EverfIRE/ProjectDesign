import test from "node:test";
import assert from "node:assert/strict";
import { planPage, checkDuplicates, changesStructure } from "../src/organize-writes.mjs";

const project = { id: "demo", revision: 7, pages: [{ id: "design", title: "设计", blocks: [] }], aiRules: {
  version: 1, rootTitles: ["设计", "研发"], requiredPaths: ["设计/材料", "研发/流程"], maxDepth: 3, requireSummary: true,
  placements: [{ kind: "page", path: "设计", prefix: "文" }, { kind: "document", path: "设计/材料", prefix: "文档-" }]
} };
const input = { title: "材质", kind: "document", markdown: "RGB", summary: "材质规则" };
test("plans only the missing ancestors, composes rules and retains manual content on update", () => {
  const plan = planPage(project, input);
  assert.deepEqual(plan, planPage(project, input));
  assert.deepEqual(plan.path, ["设计", "材料", "文档-材质"]);
  assert.equal(plan.args.steps.length, 2);
  const [parent, page] = plan.args.steps.map(s => s.args);
  assert.equal(parent.parentId, "design");
  assert.equal(page.blocks[0].content, "RGB");
  assert.equal(planPage(project, { ...input, markdown: "RGB\\n\\n第二段" }).args.steps.at(-1).args.blocks[0].content, "RGB\n\n第二段");
  assert.equal(page.parentId, parent.id);
  const next = { ...project, pages: [...project.pages, parent, page] };
  page.blocks.push({ id: "human", type: "markdown", content: "原文" });
  assert.equal(planPage(next, input).outcome, "unchanged");
  const change = planPage(next, { ...input, markdown: "HDR" });
  assert.deepEqual(change.args.steps, [{ action: "block.update", args: {
    pageId: page.id, blockId: "lj_markdown", patch: { content: "HDR" }
  } }]);
  assert.throws(() => planPage(next, { ...input, pageId: "missing" }), /ID/);
  assert.throws(() => planPage(project, { ...input, summary: undefined }), /summary/);
  assert.throws(() => planPage(project, { ...input, parentId: "design" }), /冲突/);
  assert.throws(() => planPage({ ...project, aiRules: { ...project.aiRules, maxDepth: 2 } }, input), /冲突/);
  assert.throws(() => planPage({ ...project, aiRules: { version: 2 } }, input), /版本/);
});
test("uses real ancestor arrays and refuses guesses, duplicate targets and archived originals", () => {
  const demo = structuredClone(project);
  demo.pages[0].title = "设计/材料";
  assert.equal(planPage(demo, input).args.steps.length, 3);
  demo.aiRules.placements = [];
  assert.throws(() => planPage(demo, input), /多个可用/);
  demo.aiRules.rootTitles = [];
  demo.pages = [{ id: "p", title: input.title, blocks: [{ id: "text", type: "markdown", content: "手写" }] }];
  assert.throws(() => planPage(demo, input), /Markdown/);
  demo.pages.push({ id: "other", title: " 材质 ", blocks: [] });
  assert.throws(() => planPage(demo, input), /同名/);
  assert.equal(planPage(demo, { ...input, pageId: "p", blockId: "text" }).outcome, "update");
  demo.pages[0].archived = true;
  assert.throws(() => planPage(demo, { ...input, pageId: "p" }), /同名/);
});
test("checks the final siblings, shared originals, duplicates within a batch and explicit copies", () => {
  const before = { id: "p", pages: [{ id: "a", title: "Note" }], resources: [{ id: "x", name: "原件" }] };
  const after = { ...before, pages: [...before.pages, { id: "b", title: "ＮＯＴＥ 副本" }] };
  assert.throws(() => checkDuplicates(before, after, {}), /同名/);
  checkDuplicates(before, after, { action: "page.duplicate", args: { id: "b" } });
  after.pages[1].parentId = "a";
  checkDuplicates(before, after, {});
  assert.throws(() => checkDuplicates(before, { ...after, resources: [...before.resources, { id: "y", name: "原件" }] }, {}), /同名/);
  assert.throws(() => checkDuplicates(before, { ...after, documents: [{ id: "a", name: "图" }, { id: "b", name: "图" }] }, {}), /同名/);
  assert.equal(changesStructure({ ops: [{ kind: "doc:add" }] }), true);
  assert.equal(changesStructure({ action: "project.batch", args: { steps: [{ action: "smartTable.create" }] } }), true);
});

test("distinguishes historical conflicts and required directories from new version copies", () => {
  const project = { id: "example", pages: [
    { id: "first", title: "设计", blocks: [] }, { id: "second", title: "设计", blocks: [] }
  ] };
  const batch = { action: "project.batch", args: { steps: [] } };
  const withPage = title => ({ ...project, pages: [...project.pages, { id: "new", title, blocks: [] }] });
  checkDuplicates(project, withPage("其他"), batch);
  for (const title of ["设计 备份", "设计-v2", "设计-2026-12-01", "设计 (2)"])
    assert.throws(() => checkDuplicates(project, withPage(title), batch), /同名/);
  project.aiRules = { version: 1, requiredPaths: ["设计-v2"] };
  checkDuplicates(project, withPage("设计-v2"), batch);
  assert.throws(() => checkDuplicates(project, withPage("设计"), batch), /同名/);
});

test("routes typed pages and resources together without treating a resource as a dedicated table page", () => {
  const project = { id: "p", revision: 2, pages: [], resources: [], aiRules: {
    version: 1, rootTitles: ["开发", "文档"],
    placements: [
      { kind: "smartTable", path: "开发/任务", prefix: "表-" },
      { kind: "resource", path: "开发", prefix: "共享-" },
      { kind: "document", path: "文档", prefix: "正文-" }
    ]
  } };
  const plan = planPage(project, { kind: "smartTable", title: "迭代" });
  assert.deepEqual(plan.path, ["开发", "任务", "表-迭代"]);
  const [resource, page] = plan.args.steps.slice(-2);
  assert.equal(resource.action, "resource.create");
  assert.equal(resource.args.name, "共享-迭代");
  assert.equal(page.args.resourceId, resource.args.id);
  assert.throws(() => planPage(project, { kind: "smartTable", title: "迭代", directory: ["文档"] }), /规则/);
  assert.throws(() => planPage(project, { kind: "smartTable", title: "迭代", resourceId: "lost" }), /原资料/);
});
