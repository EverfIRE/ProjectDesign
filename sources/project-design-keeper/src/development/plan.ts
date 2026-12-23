import type { EvidenceDocs } from "./documented-plan.js";
import { discoverTracker, trackerData } from "./tracker.js";
import { projectProgress, projectContext } from "./tracker-plan.js";
import { createHash } from "node:crypto";
import { normalized, placement, stem, titleVariants } from "../../../luojian-mcp/src/organization.mjs";
import type { Actor, Plan, Progress, Snapshot, Step, Target } from "./types.js";

export type Row = { id: string; values: Record<string, any> };
type Block = { id: string; type: string; content?: string; resourceId?: string };
type Field = {
  id: string;
  title: string;
  type: string;
  options?: string[];
  recordLinkSettings?: { tableId: string; multiple: boolean };
};
type Table = { id: string; title: string; fields: Field[]; records: Row[] };

const field = (id: string, title: string, type = "text"): Field => ({ id, title, type });
const link = (id: string, title: string, tableId: string): Field => ({
  id,
  title,
  type: "recordLink",
  recordLinkSettings: { tableId, multiple: false }
});
const scope = [field("module", "功能模块"), field("pageId", "功能页 ID")];
const contributor = [field("actor", "贡献人"), field("actorId", "账号 ID"), field("provider", "身份来源")];
const time = [field("day", "日期", "date"), field("at", "发生时间（ISO）")];
const taskCode = field("taskId", "任务号");
const taskTitle = field("task", "任务");
const taskLink = link("taskLink", "关联任务", "tasks");
const summary = field("summary", "进展摘要", "longText");
const next = field("next", "下一步", "longText");
const blocker = field("blocker", "阻塞原因", "longText");
const eventId = field("eventId", "记录编号");
const kindLabels: Record<Progress["kind"], string> = {
  development: "开发",
  research: "调研",
  fix: "修复",
  test: "测试",
  delivery: "交付",
  blocker: "阻塞",
  decision: "决策",
  acceptance: "验收",
  correction: "更正"
};

function table(id: string, title: string, fields: Field[], hiddenFieldIds: string[]) {
  return { id, title, fields, views: [{ id: "grid", title: "表格", type: "grid", options: { hiddenFieldIds } }] };
}

const definitions = [
  table(
    "tasks",
    "任务",
    [
      taskTitle,
      taskCode,
      ...scope,
      field("owner", "负责人"),
      field("ownerId", "负责人 ID"),
      { ...field("status", "状态", "select"), options: ["进行中", "阻塞中", "待验收", "已验收"] },
      summary,
      blocker,
      next,
      ...time
    ],
    ["ownerId", "pageId", "at"]
  ),
  table(
    "events",
    "开发记录",
    [
      summary,
      ...time,
      ...contributor,
      taskLink,
      taskCode,
      taskTitle,
      ...scope,
      field("category", "类型"),
      field("kind", "类型代码"),
      field("details", "变更详情", "longText"),
      field("verification", "验证结果", "longText"),
      field("evidence", "依据", "longText"),
      blocker,
      next,
      field("current", "功能摘要快照", "longText"),
      field("confirmed", "已确认", "checkbox"),
      eventId,
      field("corrects", "更正的记录编号"),
      field("digest", "内容指纹"),
      field("status", "任务状态快照"),
      field("historyId", "历程块 ID"),
      field("historyHash", "历程块指纹")
    ],
    ["at", "actorId", "provider", "pageId", "task", "kind", "current", "digest", "historyId", "historyHash"]
  ),
  table(
    "artifacts",
    "交付成果",
    [
      field("name", "成果"),
      field("version", "版本"),
      field("reference", "交付位置", "longText"),
      ...time,
      ...contributor,
      taskLink,
      link("eventLink", "关联开发记录", "events"),
      taskCode,
      ...scope,
      eventId
    ],
    ["actorId", "provider", "pageId", "at", "eventId"]
  )
];

function hash(...parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

const stable = (prefix: string, ...parts: unknown[]) => "pdk_" + prefix + "_" + hash(...parts).slice(0, 24);
const currentId = "pdk_current";
const historyHeading = "pdk_history_heading";

function locate(snapshot: Snapshot, target: Target) {
  const { project } = snapshot;
  if (project.id !== target.projectId) throw new Error("当前工程与绑定的工程不符。");
  const page = project.pages.find((item) => item.id === target.pageId);
  if (page && (page.archived || (page.kind && page.kind !== "document") || !Array.isArray(page.blocks))) {
    throw new Error("功能页已归档或不是普通文档，无法写入。");
  }
  const resource = project.resources.find((item) => item.id === target.resourceId);
  if (resource && (resource.archived || resource.type !== "smartTable" || !Array.isArray(resource.smartTable?.tables))) {
    throw new Error("绑定的资料不是智能表格。");
  }
  const tables: Table[] = resource?.smartTable.tables ?? [];
  for (const spec of definitions) {
    const existing = tables.find((item) => item.id === spec.id);
    if (!existing) continue;
    for (const wanted of spec.fields) {
      const found = existing.fields.find((f) => f.id === wanted.id);
      if (
        !found ||
        found.type !== wanted.type ||
        (wanted.recordLinkSettings &&
          (found.recordLinkSettings?.tableId !== wanted.recordLinkSettings.tableId ||
            Object.hasOwn(found.recordLinkSettings, "sourceResourceId"))) ||
        wanted.options?.some((option) => !found.options?.includes(option))
      ) {
        throw new Error("追踪表字段不兼容，请检查 " + spec.title + " / " + wanted.title);
      }
    }
  }
  const blocks: Block[] = page?.blocks ?? [];
  return { page, blocks, resource, tables };
}

function template(target: Target): Block[] {
  return [
    { id: "pdk_manual_heading", type: "heading", content: "功能说明" },
    { id: "pdk_manual", type: "markdown", content: "" },
    { id: "pdk_current_heading", type: "heading", content: "当前实现（AI 摘要）" },
    { id: currentId, type: "markdown", content: "" },
    { id: "pdk_tracking", type: "smartTable", resourceId: target.resourceId },
    { id: historyHeading, type: "heading", content: "开发历程" }
  ];
}

const trackingName = "开发跟踪";

function routeFor(snapshot: Snapshot, target: Target) {
  const { page, resource, blocks } = locate(snapshot, target);
  const route = placement(snapshot.project, {
    title: target.module,
    kinds: blocks.some(b => b.type === "diagram") ? ["document", "graph"] : ["document"],
    page, parentId: target.parentPageId, tracker: trackingName, resource, development: true,
    defaultDirectory: target.pageId.startsWith("pdk_feature_") ? "研发记录" : undefined
  });
  if (route.summaryRequired && page && !page.summary?.trim())
    throw Error("项目 AI 写入规则要求摘要，请先为已有功能页补充摘要。");
  return route;
}

// Resolve identities before planning. Reuse by name is limited to Keeper
// templates. An interactive, explicit ID is required for other documents.
export function resolveTarget(
  snapshot: Snapshot, requested: Target,
  options: { pageId?: string; resourceId?: string; bound: boolean; joined: boolean }
): Target {
  const { project } = snapshot;
  const target = { ...requested };
  if (options.bound && target.tracker) {
    trackerData(project, target);
    return target;
  }
  const projectTable = discoverTracker(project, options.resourceId);
  if (projectTable) {
    if (options.bound) throw Error("工程已有独立的任务表，请核对原绑定，不能自动切换。");
    const { pageId, resourceId, tracker } = projectTable;
    if (target.parentPageId) throw Error("项目按知识页归属规则存放记录，请在记录时指定知识目录。");
    if (options.pageId && options.pageId !== pageId) {
      const page = project.pages.find(p => p.id === options.pageId);
      if (!page || page.archived || (page.kind && page.kind !== "document")) throw Error("找不到指定的知识页面。");
      placement(project, { title: page.title, kinds: ["document"], page });
      target.knowledgePageId = page.id;
    }
    return { ...target, pageId, resourceId, tracker };
  }
  const pageNames = titleVariants(project, target.module, ["page", "document"]);
  const matches = project.pages.filter(p => p.id === target.pageId || pageNames.has(normalized(p.title)));
  if (!matches.length && options.joined) {
    // Project renames must not leave a new default feature per project name.
    for (const p of project.pages) {
      if (!p.blocks?.some((b: Block) => b.id === "pdk_tracking")) continue;
      const prefixes = (project.aiRules?.placements ?? []).map((r: any) => r.prefix).filter(Boolean);
      for (const prefix of ["", ...prefixes]) {
        if (!p.title.startsWith(prefix)) continue;
        const module = p.title.slice(prefix.length);
        if (module.endsWith(" 研发记录") && p.id === "pdk_feature_" + hash(project.id, module).slice(0, 20)) {
          matches.push(p);
          target.module = module;
          break;
        }
      }
    }
  }
  if (matches.length > 1) throw Error("已有同名或多个候选功能页，请先核对原页面。");
  const [page] = matches;
  if (!page && project.pages.some(p => [...pageNames].some(title => stem(title) === stem(p.title))))
    throw Error("已有疑似同一模块的功能页，请核对原件，避免另建版本或备份页。");
  if (options.bound && (!page || page.id !== target.pageId)) throw Error("已绑定的功能页不存在，请核对原件。");
  const tracking = page?.blocks?.find((b: Block) => b.id === "pdk_tracking");
  if (page && page.id !== target.pageId) {
    if (options.pageId || !tracking?.resourceId)
      throw Error("已有同名页面，请使用原页面 ID 核对绑定，不能另建副本。");
    target.pageId = page.id;
  }
  const trackerNames = titleVariants(project, trackingName, ["resource"]);
  const embedded = new Set(project.pages.flatMap(p => (p.blocks ?? [])
    .filter((b: Block) => b.id === "pdk_tracking" && b.type === "smartTable" && b.resourceId)
    .map((b: Block) => b.resourceId)));
  const wanted = options.resourceId ?? (options.bound ? target.resourceId : tracking?.resourceId);
  const resources = project.resources.filter(r => r.id === (wanted ?? target.resourceId) ||
    trackerNames.has(normalized(r.name)) || (!wanted && embedded.has(r.id)));
  if (resources.length > 1 || (wanted && resources.length && resources[0].id !== wanted))
    throw Error("已有同名或多个候选开发跟踪表，请核对原资料 ID。");
  const [resource] = resources;
  if (!resource && (options.bound || tracking || (!wanted && embedded.size)))
    throw Error("原开发跟踪表不存在，请检查已有引用。");
  if (resource) {
    if (!options.resourceId && !options.bound && !embedded.has(resource.id))
      throw Error("已有同名资料，无法确认属于 Keeper，请核对原资料 ID。");
    if (!embedded.has(resource.id) && !resource.smartTable?.tables?.some((t: Table) =>
        t.id === "events" && t.fields.some(f => f.id === "historyHash")))
      throw Error("不能在现有非 Keeper 智能表格中追加开发跟踪表，请核对项目任务字段。");
    target.resourceId = resource.id;
  }
  // A discovered target must pass exactly the same ownership checks as
  // unattended setup, even if the caller is using interactive mode.
  if (target.pageId !== requested.pageId || (!options.resourceId && resource && !options.bound && !options.pageId))
    assertAutomaticTarget(snapshot, target);
  return target;
}

// Unlike interactive setup, unattended setup must never repair an existing
// document or attach a tracker to a page with an ambiguous owner.
export function assertAutomaticTarget(snapshot: Snapshot, target: Target): void {
  if (target.tracker) {
    trackerData(snapshot.project, target);
    return;
  }
  const { page, resource, tables } = locate(snapshot, target);
  const { pages, resources } = snapshot.project;
  const name = normalized;
  const pageNames = titleVariants(snapshot.project, target.module, ["page", "document"]);
  const names = titleVariants(snapshot.project, trackingName, ["resource"]);
  if (resource?.name) names.add(name(resource.name));
  if (
    pages.some((p) => p !== page && (p.id === target.pageId || pageNames.has(name(p.title)))) ||
    resources.some((r) => r !== resource && (r.id === target.resourceId || names.has(name(r.name))))
  ) {
    throw Error("已有同名或重复编号的页面或资料，无法自动绑定。");
  }
  if (page && (!pageNames.has(name(page.title)) || (target.parentPageId && page.parentId !== target.parentPageId))) {
    throw Error("已有功能页名称或上级页面不符，无法自动绑定。");
  }
  const ancestors = new Set([target.pageId]);
  let parent = target.parentPageId ?? page?.parentId;
  while (parent) {
    const matches = pages.filter((p) => p.id === parent);
    if (matches.length !== 1 || matches[0].archived || ancestors.has(parent))
      throw Error("上级页面不存在、已归档或层级异常，无法自动绑定。");
    ancestors.add(parent);
    parent = matches[0].parentId;
  }

  // A shared table is expected across features. Every visible embedding must
  // be the unique tracking block of a complete Keeper feature template.
  const expected = template(target);
  const managed = new Set<string>();
  for (const item of pages) {
    const blocks: Block[] = item.blocks ?? [];
    const refs = blocks.filter((b) => b.resourceId === target.resourceId);
    if (item !== page && !refs.length && item.resourceId !== target.resourceId) continue;
    if (
      !resource ||
      item.archived ||
      (item.kind && item.kind !== "document") ||
      item.resourceId === target.resourceId ||
      managed.has(item.id) ||
      refs.length !== 1 ||
      expected.some((spec) => {
        const matches = blocks.filter((b) => b.id === spec.id);
        const block = matches[0];
        return (
          matches.length !== 1 ||
          block.type !== spec.type ||
          (block.resourceId || "") !== (spec.resourceId || "") ||
          (spec.type === "heading" && block.content !== spec.content) ||
          (spec.type === "markdown" && typeof block.content !== "string")
        );
      })
    ) {
      throw Error("已有页面缺少完整的 Keeper 模板或存在其他页面引用，无法自动绑定。");
    }
    managed.add(item.id);
  }
  if (!resource) return;
  if (resource.archived || !managed.size) throw Error("开发跟踪表已归档或没有对应的 Keeper 功能页。");
  for (const spec of definitions) {
    const matches = tables.filter((t) => t.id === spec.id);
    const table = matches[0];
    if (
      matches.length !== 1 ||
      !Array.isArray(table.records) ||
      spec.fields.some((field) => {
        const columns = table.fields.filter((f) => f.id === field.id);
        return columns.length !== 1 || (field.recordLinkSettings && columns[0].recordLinkSettings?.multiple !== false);
      })
    ) {
      throw Error("Keeper 开发跟踪表不完整或关联配置不符，无法自动绑定。");
    }
    for (const { values } of table.records) {
      if (
        (values.pageId === target.pageId || name(values.module) === name(target.module)) &&
        (!page || values.pageId !== target.pageId || values.module !== target.module)
      ) {
        throw Error("开发跟踪表中的模块和功能页对应关系不符，无法自动绑定。");
      }
    }
  }
}

export function setupPlan(snapshot: Snapshot, target: Target): Plan {
  if (target.tracker) {
    trackerData(snapshot.project, target);
    return { steps: [], reasons: [] };
  }
  const { page, blocks, resource, tables } = locate(snapshot, target);
  const route = routeFor(snapshot, target);
  const steps: Step[] = [...route.steps];
  const missing = structuredClone(definitions.filter((spec) => !tables.some((item) => item.id === spec.id)));
  if (!resource) {
    const first = missing.shift()!;
    steps.push({
      action: "smartTable.create",
      args: {
        id: target.resourceId,
        name: route.name,
        tableId: first.id,
        tableTitle: first.title,
        fields: first.fields,
        views: first.views
      }
    });
  }
  if (resource && missing.length && tables.some(t => !definitions.some(d => d.id === t.id)))
    throw Error("不能在已有业务表中补建 Keeper 模板。");
  if (missing.length) {
    const operations: object[] = missing.map((table) => ({ type: "table:add", table }));
    operations.push({ type: "table:activate", tableId: resource?.smartTable.activeTableId ?? "tasks" });
    steps.push({ action: "smartTable.edit", args: { resourceId: target.resourceId, operations } });
  }
  if (!page) {
    if (
      target.parentPageId &&
      !snapshot.project.pages.some((item) => item.id === target.parentPageId && !item.archived)
    ) {
      throw new Error("找不到可用的上级页面。");
    }
    steps.push({
      action: "page.create",
      args: {
        id: target.pageId,
        title: route.title,
        parentId: route.parentId,
        ...(route.summaryRequired && { summary: target.module + "的当前实现、任务和开发历程。" }),
        blocks: template(target)
      }
    });
  } else {
    for (const block of template(target)) {
      const existing = blocks.find((item) => item.id === block.id);
      if (!existing) steps.push({ action: "block.add", args: { pageId: page.id, ...block } });
      else if (existing.type !== block.type || (existing.resourceId || "") !== (block.resourceId || "")) {
        throw new Error("已有功能页的内容块与绑定不符，请核对目标。");
      }
    }
  }
  return { steps, reasons: [] };
}

export function trackingData(snapshot: Snapshot, target: Target) {
  const { page, blocks, tables } = locate(snapshot, target);
  const current = blocks.find((block) => block.id === currentId && block.type === "markdown");
  if (
    !page ||
    !current ||
    typeof current.content !== "string" ||
    !blocks.some(
      (block) => block.id === "pdk_tracking" && block.type === "smartTable" && block.resourceId === target.resourceId
    ) ||
    !blocks.some((block) => block.id === historyHeading && block.type === "heading") ||
    !definitions.every((spec) => tables.some((item) => item.id === spec.id))
  ) {
    throw new Error("绑定的功能页或开发跟踪表不完整，请重新检查绑定。");
  }
  const rows = (id: string) => tables.find((table) => table.id === id)!.records;
  return {
    page,
    blocks,
    current: current.content,
    tasks: rows("tasks"),
    events: rows("events"),
    artifacts: rows("artifacts")
  };
}

function sameActor(actor: Actor, name: string, id?: string): boolean {
  // A changed visible owner with a stale account column must also be reviewed.
  return actor.nickname === name && (actor.userId || "") === (id || "");
}

export const newest = (a: Row, b: Row) => (Date.parse(b.values.at) || 0) - (Date.parse(a.values.at) || 0);

function sameTask(a: Row, b: Row) {
  return (
    a.values.pageId === b.values.pageId &&
    a.values.taskId === b.values.taskId &&
    a.values.taskLink?.length === 1 &&
    b.values.taskLink?.length === 1 &&
    a.values.taskLink[0] === b.values.taskLink[0]
  );
}

// Follow stable relation IDs as well as the visible task code. A copied, deleted
// or manually reassigned row must not lend evidence to a different module.
export function eventLinks(events: Row[], artifacts: Row[]) {
  const byId = new Map(events.map((row) => [row.id, row]));
  const outputs = new Map<string, Row[]>();
  const corrections = new Map<string, Row>();
  for (const row of artifacts) {
    const link = row.values.eventLink;
    const event = link?.length === 1 && byId.get(link[0]);
    if (!event || event.values.eventId !== row.values.eventId || !sameTask(event, row)) continue;
    if (!outputs.has(event.id)) outputs.set(event.id, []);
    outputs.get(event.id)!.push(row);
  }
  for (const row of events.filter((r) => r.values.corrects).sort(newest)) {
    const source = byId.get(stable("event", row.values.corrects));
    if (
      !source ||
      source.values.eventId !== row.values.corrects ||
      !sameTask(row, source) ||
      source.id === row.id ||
      corrections.has(source.id)
    )
      continue;
    corrections.set(source.id, row);
  }
  return { outputs, corrections };
}
const clip = (text: string, limit: number) => (text.length <= limit ? text : text.slice(0, limit - 1) + "…");
const dayOf = (at: string) => new Date(Date.parse(at) + 8 * 3600000).toISOString().slice(0, 10);

// Preserve every old character. If a person has edited a history chunk, start a new one.
// The event table remains the complete record even after reaching the page's block budget.
function appendHistory(steps: Step[], blocks: Block[], events: Row[], target: Target, event: Progress, actor: Actor, docs?: EvidenceDocs) {
  const lines = [dayOf(event.at), actor.nickname, kindLabels[event.kind], event.taskId, event.summary];
  const line =
    "- " +
    clip(lines.map((text) => text.replace(/\s+/g, " ").trim()).join(" · "), 500).replace(/[\\[\]*_~`<>]/g, "\\$&") +
    (docs ? " · " + [...docs.links.values()].join(" · ") : "");
  const last = events.find((row) => row.values.historyId)?.values;
  const tail = blocks.find((block) => block.id === last?.historyId && block.id.startsWith("pdk_log_"));
  if (
    tail?.type === "markdown" &&
    typeof tail.content === "string" &&
    tail.content.length + line.length < 8000 &&
    hash(tail.content) === last?.historyHash
  ) {
    const content = tail.content + "\n" + line;
    steps.push({ action: "block.update", args: { pageId: target.pageId, blockId: tail.id, patch: { content } } });
    return { historyId: tail.id, historyHash: hash(content) };
  }
  if (blocks.length >= 249) return {};
  const id = stable("log", target.pageId, event.id);
  if (blocks.some((block) => block.id === id)) throw new Error("开发历程已有同编号内容，请核对记录。");
  steps.push({ action: "block.add", args: { pageId: target.pageId, id, type: "markdown", content: line } });
  return { historyId: id, historyHash: hash(line) };
}

function taskStatus(event: Progress, prior?: string): string {
  if (prior === "已验收") return prior;
  if (event.blocker || event.kind === "blocker") return "阻塞中";
  if (event.kind === "acceptance") return "已验收";
  if (event.kind === "delivery" || prior === "待验收") return "待验收";
  return "进行中";
}

export function progressPlan(snapshot: Snapshot, target: Target, event: Progress, confirmed: boolean, docs?: EvidenceDocs): Plan {
  if (target.tracker) return projectProgress(snapshot, target, event, confirmed, docs);
  if (discoverTracker(snapshot.project)) throw Error("工程已启用项目任务表，请核对绑定。");
  routeFor(snapshot, target);
  const { page, blocks, current, tasks, events, artifacts } = trackingData(snapshot, target);
  const { actor } = snapshot;
  const { module, pageId, resourceId } = target;
  const steps: Step[] = [],
    reasons: string[] = [];
  const { id, at, kind, task, taskId, summary, details, verification, evidence, next, blocker, corrects } = event;
  const eventRowId = stable("event", id);
  // The same milestone may be retried on another machine with a fresh local timestamp.
  const fingerprint = (eventId: string) => hash(
    pageId,
    actor.authProvider,
    actor.userId || actor.nickname,
    eventId,
    kind,
    task,
    taskId,
    summary,
    details,
    verification,
    evidence,
    next,
    blocker,
    event.current,
    corrects ?? "",
    event.artifacts.map((item) => [item.name, item.version, item.reference])
  );
  const digest = fingerprint(id);
  const existing = events.filter((row) => row.id === eventRowId || row.values.eventId === id);
  if (existing.length) {
    if (existing.length !== 1 || existing[0].id !== eventRowId || existing[0].values.digest !== digest) {
      throw new Error("记录编号已用于其他内容，请核对后使用新的编号。");
    }
    return { steps, reasons, duplicate: true };
  }
  const local = events
    .filter((row) => row.values.pageId === pageId)
    .reverse()
    .sort(newest);
  if (local.some((row) => row.values.module && row.values.module !== module))
    reasons.push("绑定的功能页已有其他模块的开发记录");
  if (kind === "correction" && !corrects) throw new Error("更正时请提供原记录编号。");
  const matches = tasks.filter(
    (row) =>
      row.values.taskId === taskId &&
      (row.values.pageId === pageId || (!row.values.pageId && row.values.module === module))
  );
  if (matches.length > 1) throw new Error("功能模块内存在重复任务号，请先核对任务。");
  const prior = matches[0];
  // Do not grow the ledger, history blocks and artifact table just because
  // an agent reported the exact latest task state again in another turn.
  const last = local.find(row => row.values.taskId === taskId);
  const previous = last?.values;
  if (prior && last && previous && !corrects && !["decision", "acceptance"].includes(kind) &&
      typeof previous.eventId === "string" && last.id === stable("event", previous.eventId) &&
      previous.taskLink?.length === 1 && previous.taskLink[0] === prior.id &&
      sameActor(actor, previous.actor, previous.actorId) && previous.provider === actor.authProvider &&
      (!event.current || current === event.current) && previous.digest === fingerprint(previous.eventId)) {
    return { steps, reasons, duplicate: true, duplicateOf: previous.eventId };
  }
  const taskRowId = prior?.id ?? stable("task", pageId, taskId);
  if (!prior && tasks.some((row) => row.id === taskRowId)) throw new Error("任务号已被手动修改，请核对现有任务。");
  if (corrects) {
    const source = local.find(
      (row) => row.id === stable("event", corrects) && row.values.eventId === corrects && row.values.taskId === taskId
    );
    if (!source || !prior || source.values.taskLink?.length !== 1 || source.values.taskLink[0] !== prior.id) {
      throw new Error("找不到此任务下要更正的原记录。");
    }
    if (local.some((row) => row.values.corrects === corrects)) throw new Error("该记录已有更正，请引用最新更正记录。");
    if (!sameActor(actor, source.values.actor, source.values.actorId)) reasons.push("更正涉及其他成员的开发记录");
  }
  const operations: object[] = [];
  const common = { at, day: dayOf(at), taskId, module, pageId };
  const author = { actor: actor.nickname, actorId: actor.userId ?? "", provider: actor.authProvider };
  // A correction annotates a specific older event. It must not replace the
  // live task or module state, even when submitted after the latest milestone.
  const stale = Boolean(corrects) || (prior && Date.parse(prior.values.at) > Date.parse(at));
  const status = stale ? prior.values.status : taskStatus(event, prior?.values.status);
  const changes = { ...common, status, summary, next, blocker: status === "阻塞中" ? blocker || summary : "" };
  if (!prior) {
    operations.push({
      type: "record:add",
      tableId: "tasks",
      record: { id: taskRowId, values: { ...changes, task, owner: actor.nickname, ownerId: actor.userId ?? "" } }
    });
  } else if (prior.values.status !== "已验收" && !stale) {
    if (!sameActor(actor, prior.values.owner, prior.values.ownerId)) reasons.push("更新其他成员负责的任务");
    const previous = local.find((row) => row.values.taskId === taskId && !row.values.corrects)?.values;
    if (previous && !sameActor(actor, previous.actor, previous.actorId)) reasons.push("更新其他成员最近维护的任务进展");
    if (
      !previous ||
      ["at", "day", "module", "pageId", "summary", "next", "blocker", "status"].some(
        (key) => (prior.values[key] || "") !== (previous[key] || "")
      )
    ) {
      reasons.push("任务进展已由人工维护或与最近记录不一致");
    }
    // Never rename, reassign or replace a task. Only update the managed columns.
    operations.push({ type: "record:update", tableId: "tasks", recordId: taskRowId, values: changes });
  }

  const lastSummary = local.find((row) => !row.values.corrects && row.values.current)?.values;
  const isLatest = !stale && (!lastSummary || !(Date.parse(lastSummary.at) > Date.parse(at)));
  const updateCurrent = isLatest && !!event.current && event.current !== current;
  if (updateCurrent) {
    if (current !== (lastSummary?.current ?? "")) reasons.push("AI 摘要已被手动修改");
    if (lastSummary && !sameActor(actor, lastSummary.actor, lastSummary.actorId))
      reasons.push("更新其他成员的 AI 摘要");
    if (page.updatedBy && page.updatedBy !== actor.nickname) reasons.push("更新其他成员最近维护的功能页");
    steps.push({ action: "block.update", args: { pageId, blockId: currentId, patch: { content: event.current } } });
  }
  const history = appendHistory(steps, blocks, local, target, event, actor, docs);
  if (docs && history.historyId) steps.push(...docs.steps);
  const eventValues = {
    ...common,
    ...author,
    ...history,
    task,
    taskLink: [taskRowId],
    eventId: id,
    digest,
    kind,
    category: kindLabels[kind],
    status,
    summary,
    details,
    verification,
    evidence: evidence.join("\n"),
    next,
    blocker: blocker || (kind === "blocker" ? summary : ""),
    current: updateCurrent || corrects ? event.current : "",
    corrects: corrects ?? "",
    confirmed
  };
  operations.push({ type: "record:add", tableId: "events", record: { id: eventRowId, values: eventValues } });
  const outputs = new Map<string, Row>();
  for (const { name, version, reference } of event.artifacts) {
    const artifactId = stable("artifact", id, name, version, reference);
    if (artifacts.some((row) => row.id === artifactId)) throw new Error("交付成果编号已使用，请核对原记录。");
    outputs.set(artifactId, {
      id: artifactId,
      values: {
        ...common,
        ...author,
        name,
        version,
        reference,
        eventId: id,
        taskLink: [taskRowId],
        eventLink: [eventRowId]
      }
    });
  }
  if (outputs.size) operations.push({ type: "record:addMany", tableId: "artifacts", records: [...outputs.values()] });
  steps.push({ action: "smartTable.edit", args: { resourceId, operations } });
  return { steps, reasons };
}

export function readContext(snapshot: Snapshot, target: Target, taskId?: string): object {
  if (target.tracker) return projectContext(snapshot, target, taskId);
  const { blocks, current, tasks, events, artifacts } = trackingData(snapshot, target);
  const local = (row: Row) => row.values.pageId === target.pageId && (!taskId || row.values.taskId === taskId);
  const { outputs, corrections } = eventLinks(events, artifacts);
  const values = (row: Row, keys: string[]) =>
    Object.fromEntries(keys.map((key) => [key, clip(String(row.values[key] ?? ""), 400)]));
  const recent = (rows: Row[]) => rows.filter(local).reverse().sort(newest);
  const records = recent(events);
  const manual = blocks.find((block) => block.id === "pdk_manual" && block.type === "markdown");
  return {
    module: target.module,
    pageId: target.pageId,
    resourceId: target.resourceId,
    revision: snapshot.project.revision,
    current: clip(current, 3000),
    manual: clip(manual?.content ?? "", 2000),
    tasks: recent(tasks)
      .slice(0, 12)
      .map((row) => values(row, ["taskId", "task", "owner", "ownerId", "status", "summary", "blocker", "next", "at"])),
    events: records.slice(0, 8).map((row) => ({
      ...values(row, [
        "eventId",
        "at",
        "taskId",
        "actor",
        "actorId",
        "provider",
        "kind",
        "summary",
        "verification",
        "evidence",
        "corrects"
      ]),
      correctedBy: corrections.get(row.id)?.values.eventId
    })),
    artifacts: records
      .flatMap((row) => outputs.get(row.id) ?? [])
      .slice(0, 5)
      .map((row) => values(row, ["eventId", "at", "taskId", "name", "version", "reference"]))
  };
}
