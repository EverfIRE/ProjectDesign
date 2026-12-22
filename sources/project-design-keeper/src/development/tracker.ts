import { z } from "zod";
import { ancestors, normalized, placement } from "../../../luojian-mcp/src/organization.mjs";
import type { ProjectData, Target } from "./types.js";
import { directory, hash, short } from "./state.js";

const aliases = {
  owner: ["姓名", "负责人", "成员", "owner", "name"],
  week: ["ISO周次", "周次", "ISO周", "isoweek", "week"],
  taskId: ["任务ID", "任务号", "任务编号", "taskid"],
  task: ["任务", "任务标题", "任务名称", "task", "title"],
  knowledge: ["关联知识页面", "知识页", "关联页面", "知识页面", "关联知识页", "knowledge", "pages"],
  result: ["执行结果", "进展摘要", "工作结果", "结果", "result"],
  status: ["状态", "任务状态", "status"],
  next: ["下一步", "后续计划", "next"],
  key: ["唯一键", "去重键", "唯一标识", "key", "uniquekey"]
};
type Column = keyof typeof aliases;
const columns = Object.keys(aliases) as Column[];
const keyPart = z.enum(["owner", "week", "taskId"]);
const id = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/);
const settings = z.object({
  version: z.literal(1),
  pageId: id.optional(),
  resourceId: id.optional(),
  tableId: id.optional(),
  fields: z.object(Object.fromEntries(columns.map(c => [c, id.optional()]))).strict().optional(),
  key: z.array(keyPart).min(1).max(3).refine(k => k.includes("taskId") && new Set(k).size === k.length)
    .default(["owner", "week", "taskId"]),
  separator: z.string().regex(/^ *[|/:#_-] *$/).max(8).optional(),
  routes: z.array(z.object({ system: short, directory, prefix: short.optional() }).strict()).max(32).default([]),
  statuses: z.object({ active: short, blocked: short, delivered: short, accepted: short }).strict().optional()
}).strict();
type Settings = z.infer<typeof settings>;
export type Tracker = {
  tableId: string;
  fields: Record<Column, string>;
  key: Settings["key"];
  separator: string;
  policy: string;
};
type Field = { id: string; type: string; title: string; options?: string[]; required?: boolean };
type Table = { id: string; fields: Field[]; title: string; records: { id: string; values: Record<string, unknown> }[] };
export type Task = { id: string; knowledge: string[] } & Record<Exclude<Column, "knowledge">, string>;

// Luojian v1 permits no extension keys in AI_RULES.json. Parse only one
// explicitly tagged, closed JSON declaration. Prose never grants authority.
function declaration(project: ProjectData): Settings | undefined {
  const rules = project.aiRules;
  if (!rules) return;
  if (rules.version !== 1) throw Error("无法识别项目 AI 写入规则版本。");
  const lines = String(rules.instructions ?? "").split(/\r?\n/).filter(line => /^\s*Keeper\s*[:：]/iu.test(line));
  if (!lines.length) return;
  if (lines.length === 1) {
    try {
      return settings.parse(JSON.parse(lines[0].replace(/^\s*Keeper\s*[:：]/iu, "")));
    } catch { /* Never echo arbitrary project data into the hook. */ }
  }
  throw Error("请检查项目 AI 写入说明中的 Keeper 声明，只能有一行有效的版本 1 JSON。");
}

const label = (s: string) => normalized(s).replace(/\s+/gu, "");
const taskName = (s: string) => /^(?:任务智能表格|任务(?:跟踪|管理)?表格?|任务台账|tasks?|tasktracker)$/iu.test(label(s));
function mapping(table: Table, spec?: Settings) {
  const fields = {} as Tracker["fields"];
  for (const c of columns) {
    const pinned = spec?.fields?.[c];
    const matches = table.fields.filter(f => pinned ? f.id === pinned : aliases[c].some(a => label(a) === label(f.title)));
    if (matches.length !== 1) continue;
    const [field] = matches;
    if (c === "knowledge" ? field.type !== "pageLink" :
        !["text", "longText"].includes(field.type) && !(c === "status" && field.type === "select")) continue;
    if (!id.safeParse(field.id).success || ["constructor", "prototype", "__proto__"].includes(field.id)) continue;
    fields[c] = field.id;
  }
  return fields;
}

function mappedRows(table: Table, fields: Tracker["fields"]): Task[] {
  return table.records.map(row => {
    const task = { id: row.id } as Task;
    for (const c of columns) {
      const v = row.values[fields[c]];
      if (c === "knowledge") {
        if (v != null && (!Array.isArray(v) || v.some(x => typeof x !== "string"))) throw Error("关联知识页面字段格式不兼容。");
        task.knowledge = v as string[] ?? [];
      } else {
        if (v != null && typeof v !== "string") throw Error("项目任务字段含非文本值，请核对字段映射。");
        task[c] = v ?? "";
      }
    }
    return task;
  });
}

export function rowKey(config: Pick<Tracker, "key" | "separator">, row: Pick<Task, "owner" | "week" | "taskId">) {
  const values = config.key.map(c => row[c].trim());
  // ISO weeks and task codes can legitimately include hyphens. Always
  // compare the separate key fields as well as the serialized key.
  if (values.some(v => !v || (values.length > 1 && !["-", "_"].includes(config.separator) && v.includes(config.separator))))
    throw Error("任务唯一键不完整或含分隔符。");
  return values.join(config.separator);
}

function inferSeparator(policy: Settings, rows: Task[]) {
  if (policy.separator || policy.key.length === 1) return policy.separator ?? " | ";
  const samples = rows.filter(row => row.key && policy.key.every(k => row[k]));
  if (!samples.length) return " | ";
  const separator = [" | ", "|", "/", " / ", ":", " : ", "#", "_", "-"].find(sep =>
    samples.every(row => policy.key.map(k => row[k].trim()).join(sep) === row.key));
  if (!separator) throw Error("任务唯一键与项目声明不一致，请核对字段顺序和分隔符。");
  return separator;
}

function referenceIssues(project: ProjectData, page: any, resource: any) {
  const issues: string[] = [];
  const typed = page.kind === "smartTable";
  if (typed && project.aiRules?.requireSummary && !page.summary?.trim()) issues.push("缺少摘要");
  try {
    const route = placement(project, { page, title: page.title, kinds: [typed ? "smartTable" : "document"],
      tracker: resource.name, resource });
    if (!typed && route.summaryRequired && !page.summary?.trim()) issues.push("缺少摘要");
  } catch { issues.push("目录或前缀与项目规则冲突"); }
  return issues;
}

export function discoverTracker(project: ProjectData, selected?: string) {
  const spec = declaration(project);
  const policy = spec ?? settings.parse({ version: 1 });
  const candidates = [];
  let reserved = !!spec || project.aiRules?.placements?.some((r: any) => r.kind === "smartTable" && taskName(r.prefix));
  for (const resource of project.resources) {
    if (resource.type !== "smartTable" || resource.archived) continue;
    const refs = project.pages.filter(p => !p.archived &&
      (p.resourceId === resource.id || p.blocks?.some((b: any) => b.type === "smartTable" && b.resourceId === resource.id)));
    const managed = refs.some(p => p.blocks?.some((b: any) => b.id === "pdk_tracking" && b.resourceId === resource.id));
    if (!spec && (managed || resource.smartTable?.tables?.some((t: Table) =>
      t.id === "events" && t.fields.some(f => f.id === "historyHash")))) continue;
    if (taskName(resource.name) || refs.some(p => taskName(p.title))) reserved = true;
    for (const table of (resource.smartTable?.tables ?? []) as Table[]) {
      const fields = mapping(table, spec);
      const count = new Set(Object.values(fields)).size;
      if ((spec?.resourceId && resource.id !== spec.resourceId) || (spec?.tableId && table.id !== spec.tableId)) continue;
      if ((taskName(table.title) && count >= 3) ||
          (fields.taskId && (fields.key || fields.week || fields.knowledge)) || count === columns.length) reserved = true;
      if (selected && selected !== resource.id) continue;
      if (count !== columns.length || !Array.isArray(table.records)) continue;
      const references = refs.map(page => ({ page, issues: referenceIssues(project, page, resource) }));
      let primary = references.filter(r => spec?.pageId ? spec.pageId === r.page.id : !r.issues.length);
      if (!spec?.pageId && !primary.length && refs.length === 1) primary = references;
      if (spec?.pageId && !primary.length) continue;
      if (primary.length !== 1) throw Error("项目任务表没有唯一可用的页面入口，请在 Keeper 声明指定 pageId。");
      const pageId = primary[0].page.id;
      const referenceIds = refs.map(p => p.id);
      const blockers = references.filter(r => r.issues.length).map(({ page, issues }) => ({
        pageId: page.id, title: page.title, issues
      }));
      const rows = mappedRows(table, fields);
      const tracker: Tracker = { tableId: table.id, fields, key: policy.key, separator: inferSeparator(policy, rows),
        policy: hash([policy, columns.map(c => {
          const f = table.fields.find(f => f.id === fields[c])!;
          return [f.id, f.type, f.options];
        })]) };
      candidates.push({ pageId, referenceIds, resourceId: resource.id, tracker, policy, rows, table, blockers });
    }
  }
  if (candidates.length > 1) throw Error("项目有多个任务表候选，请在 Keeper 声明指定 resourceId 和 tableId。");
  if (!candidates.length && reserved) throw Error("项目指定或已有任务表，但找不到兼容的字段和页面。请核对映射，未创建第二套表。");
  return candidates[0];
}

export function trackerData(project: ProjectData, target: Target) {
  const found = discoverTracker(project, target.resourceId);
  if (!target.tracker || project.id !== target.projectId || !found || found.pageId !== target.pageId ||
      hash(found.tracker) !== hash(target.tracker)) throw Error("项目任务表或规则已变化，请重新核对绑定。");
  return found;
}

export function pagePath(project: ProjectData, pageId: string) {
  return ancestors(project.pages, pageId);
}

// Shanghai civil dates, ISO week-year determined by Thursday even at New Year.
export function calendar(at: string) {
  const day = new Date(Date.parse(at) + 8 * 3600000).toISOString().slice(0, 10);
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const year = date.getUTCFullYear();
  const n = Math.floor((date.getTime() - Date.UTC(year, 0, 1)) / 604800000) + 1;
  return { day, week: `${year}-W${String(n).padStart(2, "0")}`, weekMonth: date.toISOString().slice(0, 7) };
}
