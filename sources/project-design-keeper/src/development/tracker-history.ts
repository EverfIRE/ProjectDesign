import { hash } from "./state.js";
import { calendar, trackerData, type Task } from "./tracker.js";
import type { Progress, Snapshot, Target } from "./types.js";

const labels: Record<Progress["kind"], string> = {
  development: "开发", research: "调研", fix: "修复", test: "测试", delivery: "交付",
  blocker: "阻塞", decision: "决策", acceptance: "验收", correction: "更正"
};
export const line = (s: string) => s.replace(/\\r\\n|\\n|\\u000[ad]|\s+/gu, " ").trim();
export const clip = (s: string, n = 300) => s.length <= n ? s : s.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
export const signature = (value: unknown) => hash(value).slice(0, 20);
export const actorId = ({ actor }: Snapshot) => signature([actor.authProvider, actor.userId ?? actor.nickname]);
export const taskState = (row: Task) => signature([row.id, row.key, row.owner, row.week, row.taskId, row.task, row.status, row.next, row.knowledge]);
export function fingerprint(snapshot: Snapshot, key: string, { id, at, ...data }: Progress) {
  return signature([actorId(snapshot), key, data]);
}

// One readable append per milestone in the project's own result cell.
// Keep the original (possibly handwritten) text byte-for-byte. A trailer
// binds evidence to the original row and protects against accidental edits.
export function appendResult(snapshot: Snapshot, row: Task, event: Progress, confirmed: boolean) {
  const { scope, rationale, impact } = event.knowledge ?? {};
  const values = {
    结论: event.summary, 范围: scope, 详情: event.details, 依据与取舍: rationale, 影响: impact,
    验收标准: event.criteria, 实现: event.current, 验证: event.verification, 证据: event.evidence.join(" · "),
    交付: event.artifacts.map(a => [a.name, a.version, a.reference].join(" ")).join(" · "),
    阻塞: event.blocker || (event.kind === "blocker" ? event.summary : ""), 下一步: event.next, 更正: event.corrects
  };
  const body = [`【${calendar(event.at).day} · ${labels[event.kind]}】${line(event.task)}`,
    ...Object.entries(values).filter(([, v]) => v).map(([k, v]) => k + "　" + line(v!))].join("\n");
  const meta = [event.id, event.at, event.kind, actorId(snapshot), fingerprint(snapshot, row.key, event),
    taskState(row), Number(confirmed)].join(" ");
  const result = [row.result, body + `\n〔Keeper ${meta} ${signature([row.id, row.key, body, meta])}〕`].filter(Boolean).join("\n\n");
  if (result.length > 32767) throw Error("任务结果接近单元格上限，请先核对归档方式。未截断旧记录。");
  return result;
}

export function history(row: Task) {
  const pattern = /^【\d{4}-\d\d-\d\d · [^】\n]+】[^\n]*\n(?:[\p{L}]{2,8}　[^\n]*\n)+〔Keeper ([\w.-]+) ([\dT:.Z-]+) ([a-z]+) ([a-f0-9]{20}) ([a-f0-9]{20}) ([a-f0-9]{20}) ([01]) ([a-f0-9]{20})〕$/gmu;
  const entries = [];
  let end = 0, manual = "";
  for (const m of row.result.matchAll(pattern)) {
    const [all, id, at, kind, author, digest, state, confirmed, check] = m;
    const body = all.slice(0, all.lastIndexOf("\n"));
    if (!Number.isFinite(Date.parse(at)) || !Object.hasOwn(labels, kind) ||
        signature([row.id, row.key, body, m.slice(1, 8).join(" ")]) !== check) continue;
    manual += row.result.slice(end, m.index);
    end = m.index! + all.length;
    const parts = body.split("\n");
    const value = (key: string) => parts.find(s => s.startsWith(key + "　"))?.slice(key.length + 1) ?? "";
    entries.push({
      id, at, kind, author, digest, state, confirmed: confirmed === "1", ...calendar(at),
      summary: value("结论"), details: value("详情"), verification: value("验证"), evidence: value("证据"),
      blocker: value("阻塞"), next: value("下一步"), corrects: value("更正"), artifacts: value("交付"),
      current: value("实现"), criteria: value("验收标准"), scope: value("范围"), rationale: value("依据与取舍"), impact: value("影响")
    });
  }
  manual += row.result.slice(end);
  return { entries, manual: manual.trim(), damaged: manual.includes("〔Keeper ") };
}

function weekRange(week: string) {
  if (!/^\d{4}-W\d\d$/.test(week)) return;
  const date = new Date(week.slice(0, 4) + "-01-04");
  date.setUTCDate(5 - (date.getUTCDay() || 7) + 7 * (Number(week.slice(-2)) - 1));
  const monday = date.toISOString().slice(0, 10);
  if (calendar(monday).week !== week) return;
  date.setUTCDate(date.getUTCDate() + 6);
  return { monday, sunday: date.toISOString().slice(0, 10), weekMonth: calendar(monday).weekMonth };
}

export function projectReport(snapshot: Snapshot, target: Target, filter: {
  member?: string; from?: string; to?: string; taskId?: string; offset?: number; featureOnly?: boolean
}) {
  const { rows, tracker } = trackerData(snapshot.project, target);
  if (filter.featureOnly && !target.knowledgePageId) throw Error("当前绑定覆盖项目任务表，请按任务号或成员筛选。");
  let unknownDateCount = 0, damagedCount = 0;
  const tasks = [];
  for (const row of rows) {
    if (filter.taskId && row.taskId !== filter.taskId || filter.member && row.owner !== filter.member ||
        filter.featureOnly && !row.knowledge.includes(target.knowledgePageId!)) continue;
    const { entries, manual, damaged } = history(row);
    if (damaged) damagedCount++;
    const range = weekRange(row.week);
    const includeWeek = range && (!filter.from || range.sunday >= filter.from) && (!filter.to || range.monday <= filter.to);
    const undated = Boolean(manual || !entries.length);
    if (undated && !range) unknownDateCount++;
    const includeManual = undated && (includeWeek || !filter.from && !filter.to);
    const selected = entries.filter(e => (!filter.from || e.day >= filter.from) && (!filter.to || e.day <= filter.to))
      .sort((a, b) => b.at.localeCompare(a.at));
    if (!includeManual && !selected.length) continue;
    const effective = selected.find(e => !e.corrects);
    const current = entries.filter(e => !e.corrects).sort((a,b) => b.at.localeCompare(a.at))[0];
    const corrections = new Map(entries.filter(e => e.corrects).map(e => [e.corrects, e]));
    const corrected = (id: string) => {
      const seen = new Set<string>();
      let correction = corrections.get(id);
      while (correction && corrections.has(correction.id) && !seen.has(correction.id)) {
        seen.add(correction.id);
        correction = corrections.get(correction.id);
      }
      return correction;
    };
    tasks.push({
      rowId: row.id, key: clip(row.key), taskId: clip(row.taskId), task: clip(row.task), owner: clip(row.owner),
      week: row.week, weekMonth: range?.weekMonth, knowledge: row.knowledge, currentStatus: clip(row.status),
      next: clip(row.next), latestInPeriod: effective?.summary, currentBlocker: current?.blocker,
      latestCorrectedSummary: effective && corrected(effective.id)?.summary,
      ...(includeManual && { undatedResult: clip(manual, 1600), datePrecision: range ? "week" : "unknown" }),
      entries: selected.map(({ author, digest, state, ...e }) => {
        const c = corrected(e.id);
        const previous = e.current && !e.corrects ? entries.filter(p => p.current && !p.corrects && p.at < e.at)
          .sort((a,b) => b.at.localeCompare(a.at))[0] : undefined;
        return { ...e, implementation: e.current && !e.corrects ? {
          previousEventId: previous?.id ?? null, before: previous?.current ?? null, after: e.current, truncated: false
        } : undefined, correctedBy: c?.id, correction: c && { summary: c.summary, at: c.at, verification: c.verification, evidence: c.evidence } };
      })
    });
  }
  tasks.sort((a, b) => b.week.localeCompare(a.week) || (b.entries[0]?.at ?? "").localeCompare(a.entries[0]?.at ?? ""));
  const count = tasks.reduce((n, t) => n + t.entries.length, 0);
  const corrections = tasks.reduce((n, t) => n + t.entries.filter(e => e.corrects).length, 0);
  const offset = filter.offset ?? 0;
  const page = tasks.slice(offset, offset + 12);
  while (page.length > 1 && Buffer.byteLength(JSON.stringify(page)) > 300 * 1024) page.pop();
  return {
    revision: snapshot.project.revision, resourceId: target.resourceId, tableId: tracker.tableId, timezone: "Asia/Shanghai",
    taskCount: tasks.length, eventCount: count, correctionCount: corrections, milestoneCount: count - corrections,
    coverage: "按上海日期筛选，周归周四所在月。仅有周次的原文按周交集列为未定日资料，不计为已验证事件。当前状态不代表历史状态。",
    unknownDateCount, damagedCount, tasks: page, nextOffset: offset + page.length < tasks.length ? offset + page.length : null
  };
}
