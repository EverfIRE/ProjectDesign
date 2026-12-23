import type { EvidenceDocs } from "./documented-plan.js";
import { normalized, stableId } from "../../../luojian-mcp/src/organization.mjs";
import type { Progress, Snapshot, Target, Plan, Step, ProjectData } from "./types.js";
import { hash } from "./state.js";
import { calendar, rowKey, trackerData, type Task } from "./tracker.js";
import { actorId, appendResult, clip, fingerprint, history, taskState } from "./tracker-history.js";
import { hasBacklink, knowledgeContext, pageSteps, periodic, resolveKnowledge } from "./tracker-pages.js";

type Data = ReturnType<typeof trackerData>;
function identify(data: Data, parts: Pick<Task, "owner" | "week" | "taskId">) {
  const key = rowKey(data.tracker, parts);
  const matches = data.rows.filter(r => normalized(r.key) === normalized(key) ||
    data.tracker.key.every(k => normalized(parts[k]) === normalized(r[k])));
  if (matches.length > 1) throw Error("项目内存在重复任务唯一键，请先核对原行。");
  const row = matches[0];
  if (row && (row.key !== key || data.tracker.key.some(k => row[k] !== parts[k])))
    throw Error("任务唯一键与字段不一致，请先核对原行。");
  return { row, key };
}

function taskStatus(data: Data, event: Progress, prior?: Task) {
  const map = data.policy.statuses ?? { active: "进行中", blocked: "阻塞中", delivered: "待验收", accepted: "已验收" };
  const status = event.kind === "acceptance" ? map.accepted :
    event.blocker || event.kind === "blocker" ? map.blocked :
    event.kind === "delivery" ? map.delivered : event.status || prior?.status || map.active;
  if (event.kind !== "acceptance" && event.status && (event.status === map.accepted || /已验收|验收通过|通过验收|验收完成|accepted/iu.test(event.status)))
    throw Error("只有真实验收记录可以写入验收状态。");
  const field = data.table.fields.find(f => f.id === data.tracker.fields.status)!;
  if (field.type === "select" && !field.options?.includes(status)) throw Error("请在项目声明中映射已有的任务状态选项。");
  return prior?.status === map.accepted ? prior.status : status;
}

function previousWeek(data: Data, owner: string, week: string, taskId: string) {
  const rows = data.rows.filter(r => r.owner === owner && r.taskId === taskId && r.week < week)
    .sort((a, b) => b.week.localeCompare(a.week));
  if (rows.length && rows[0].week === rows[1]?.week) throw Error("上一周期有重复任务，请先核对。");
  return rows[0];
}

export function projectProgress(snapshot: Snapshot, target: Target, event: Progress, confirmed: boolean, docs?: EvidenceDocs): Plan {
  const { project, actor } = snapshot;
  const data = trackerData(project, target);
  const { tracker, rows, blockers } = data;
  const reasons: string[] = [];
  const { week } = calendar(event.at);
  const { taskId, corrects } = event;
  const parts = { owner: actor.nickname, taskId, week };
  if (event.kind === "correction" && !corrects) throw Error("更正记录必须指向原事件。");
  const sources = corrects ? rows.filter(r => r.taskId === taskId && history(r).entries.some(e => e.id === corrects)) : [];
  if (corrects && sources.length !== 1) throw Error("无法唯一定位同一任务的原记录。");
  const { row: prior, key } = identify(data, sources[0] ?? parts);
  const id = prior?.id ?? stableId("task", project.id, target.resourceId, tracker.tableId, key);
  if (rows.filter(r => r.id === id).length !== Number(!!prior)) throw Error("原任务行 ID 冲突，请核对手动修改。");
  const parsed = prior && history(prior);
  const entries = parsed?.entries ?? [];
  if (parsed?.damaged) throw Error("原任务的记录已改变，请核对事件内容及唯一键。");
  const last = entries.at(-1);
  const existing = entries.find(e => e.id === event.id);
  const digest = fingerprint(snapshot, key, event);
  if (rows.some(r => r.id !== id && r.result.includes("〔Keeper " + event.id + " ")) ||
      existing && existing.digest !== digest) throw Error("相同事件 ID 已用于其他任务或内容。");
  if (prior && (existing || (!corrects && last?.digest === digest && !["decision", "acceptance"].includes(event.kind)))) {
    if (last?.state !== taskState(prior)) throw Error("记录已存在但任务行已改变，请核对。");
    for (const pageId of prior.knowledge) {
      const page = project.pages.find(p => !p.archived && p.id === pageId);
      if (!hasBacklink(page, target, prior))
        throw Error("任务已存在但知识反链不完整，请先核对。");
    }
    return { steps: [], reasons, duplicate: true, duplicateOf: existing ? undefined : last!.id };
  }
  if (blockers.length) throw Error("任务表引用页不符合项目规则，已暂存。请用 development_context 查看 blockers 并修复后重试。");
  if (corrects && entries.some(e => e.corrects === corrects)) throw Error("此事件已有更正，请引用最后一条更正。");
  if (prior && (prior.owner !== actor.nickname || last && last.author !== actorId(snapshot)))
    reasons.push("更新其他成员负责或维护的任务");
  if (prior && last && last.state !== taskState(prior)) reasons.push("任务字段已由人工修改");
  const stale = !!corrects || entries.some(e => !e.corrects && Date.parse(e.at) > Date.parse(event.at));
  const source = prior ?? previousWeek(data, actor.nickname, week, taskId);
  if (!source && rows.some(r => r.owner === actor.nickname && normalized(r.task) === normalized(event.task) &&
    (r.week === week || /^TASK-[A-F0-9]{10}$/.test(event.taskId))))
    throw Error("项目已有同名任务，请核对并复用其任务 ID。");
  const links = source?.knowledge ?? [];
  const route = stale ? undefined : resolveKnowledge(project, data, target, event, links);
  const knowledge = [...new Set([...(prior?.knowledge ?? []), ...(route ? [route.pageId] : [])])];
  if (knowledge.length > 50) throw Error("关联页面数量超过表格限制。");
  const row: Task = prior ? { ...prior } : {
    ...parts, id, key, task: source?.task || event.task, result: "", next: "", status: "", knowledge
  };
  if (!stale) {
    row.knowledge = knowledge;
    row.status = taskStatus(data, event, prior);
    if (event.next) row.next = event.next;
    if (source && source.task && normalized(source.task) !== normalized(event.task))
      reasons.push("任务标题与已有记录不一致");
    if (prior && !last && ((prior.next && prior.next !== row.next) || (prior.status && prior.status !== row.status)))
      reasons.push("更新人工维护的状态或下一步");
  }
  row.result = appendResult(snapshot, row, event, confirmed);
  const values: Record<string, unknown> = {};
  for (const col of Object.keys(tracker.fields) as (keyof typeof tracker.fields)[]) {
    if (!prior || hash(row[col]) !== hash(prior[col])) values[tracker.fields[col]] = row[col];
  }
  const tableId = tracker.tableId;
  const operation = prior ? { type: "record:update", tableId, recordId: id, values } :
    { type: "record:add", tableId, record: { id, values } };
  const steps = pageSteps(snapshot, target, data, row, event, route, reasons, docs);
  if (docs) steps.push(...docs.steps);
  const proof = captureProof(project, row, steps);
  steps.push({ action: "smartTable.edit", args: { resourceId: target.resourceId, operations: [operation] } });
  if (steps.length > 64) throw Error("本次涉及的目录超过原子批次上限，未拆分写入。");
  return { steps, reasons: [...new Set(reasons)], proof };
}

export type Proof = {
  rowId: string;
  rowHash: string;
  pages: { id: string; identity: string; blocks: [string, string][] }[];
};
const identity = (page: any) => hash([page.title, page.parentId ?? null, page.summary ?? ""]);
const blockHash = (block: any) => hash([block.type, block.type === "pageLink" ? block.pageId : block.content]);
const rowHash = (row: Task) => hash([taskState(row), row.result]);

// Retain only expected fingerprints for a failed read-back. A retry can
// verify the same applied batch, but cannot blindly submit it a second time.
function captureProof(project: ProjectData, row: Task, steps: Step[]): Proof {
  const pages = new Map<string, any>();
  for (const { action, args } of steps) {
    const a: any = args;
    const id = action === "page.create" ? a.id : a.pageId;
    if (!pages.has(id)) {
      const page = action === "page.create" ? a : project.pages.find(p => p.id === id);
      pages.set(id, { ...page, blocks: action === "page.create" ? page.blocks : [] });
    }
    const page = pages.get(id);
    if (action === "page.update") page.summary = a.patch.summary;
    if (action === "block.add") page.blocks.push({ ...a, pageId: a.targetPageId });
    if (action === "block.update") page.blocks.push({ type: "markdown", id: a.blockId, content: a.patch.content });
  }
  return { rowId: row.id, rowHash: rowHash(row), pages: [...pages.values()].map(p => ({
    id: p.id, identity: identity(p), blocks: p.blocks.map((b: any) => [b.id, blockHash(b)])
  })) };
}

export function verifyProgress(snapshot: Snapshot, target: Target, proof: Proof, revision: number) {
  const { project } = snapshot;
  const data = trackerData(project, target);
  const row = data.rows.find(r => r.id === proof.rowId);
  if (project.revision < revision || !row || identify(data, row).row !== row || rowHash(row) !== proof.rowHash)
    throw Error("任务写入后回读不一致，请核对任务行，未确认同步。");
  for (const expected of proof.pages) {
    const page = project.pages.find(p => p.id === expected.id && !p.archived);
    if (!page || identity(page) !== expected.identity || expected.blocks.some(([id, digest]) =>
      !page.blocks.some((b: any) => b.id === id && blockHash(b) === digest)))
      throw Error("知识或父页摘要回读不一致，未确认同步。");
  }
  for (const id of row.knowledge) {
    const page = project.pages.find(p => p.id === id && !p.archived);
    if (!hasBacklink(page, target, row))
      throw Error("知识页与任务行双向关联回读不一致，未确认同步。");
  }
}

export function projectContext(snapshot: Snapshot, target: Target, taskId?: string) {
  const { project } = snapshot;
  const { tracker, rows, policy, blockers } = trackerData(project, target);
  const selected = rows.filter(r => (!taskId || r.taskId === taskId) &&
    (!target.knowledgePageId || r.knowledge.includes(target.knowledgePageId))).sort((a, b) =>
      b.week.localeCompare(a.week) || Number(b.owner === snapshot.actor.nickname) - Number(a.owner === snapshot.actor.nickname));
  const slice = selected.slice(0, 12);
  const events = slice.flatMap(row => history(row).entries.map(e => ({
    eventId: e.id, at: e.at, taskId: row.taskId, actor: row.owner, kind: e.kind, summary: e.summary,
    verification: clip(e.verification), evidence: clip(e.evidence, 600), corrects: e.corrects, artifacts: clip(e.artifacts)
  }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
  return {
    mode: "project", module: target.module, pageId: target.pageId, resourceId: target.resourceId, revision: project.revision,
    tableId: tracker.tableId, fields: tracker.fields, key: tracker.key, separator: tracker.separator, blockers,
    routes: policy.routes.length ? policy.routes : project.aiRules?.placements?.filter(
      (p: any) => p.kind === "document" && !periodic((p.path ?? "").split("/"))),
    statuses: policy.statuses, knowledgePageId: target.knowledgePageId, taskCount: selected.length,
    tasks: slice.map(r => ({
      ...r, result: r.result.replace(/\n〔Keeper [^\n]*〕/gu, "").slice(-1200), next: clip(r.next),
      pages: r.knowledge.map(id => knowledgeContext(project, id))
    })),
    events
  };
}
