import { projectReport } from "./tracker-history.js";
import type { Snapshot, Target } from "./types.js";
import { eventLinks, newest, trackingData, type Row } from "./plan.js";

const trim = (value: unknown, limit = 500) => String(value ?? "").slice(0, limit);
const groupKey = (row: Row) => JSON.stringify([row.values.pageId, row.values.taskId, row.values.taskLink?.[0]]);

export function report(
  snapshot: Snapshot,
  target: Target,
  filter: {
    from?: string;
    to?: string;
    member?: string;
    taskId?: string;
    offset?: number;
    featureOnly?: boolean;
  }
) {
  if (target.tracker) return projectReport(snapshot, target, filter);
  const { tasks, events, artifacts } = trackingData(snapshot, target);
  const { outputs, corrections } = eventLinks(events, artifacts);
  const taskById = new Map(tasks.map((row) => [row.id, row]));
  const inScope = events.filter(
    ({ values: v }) =>
      v.eventId &&
      v.pageId &&
      v.taskId &&
      (!filter.featureOnly || v.pageId === target.pageId) &&
      (!filter.from || v.day >= filter.from) &&
      (!filter.to || v.day <= filter.to) &&
      (!filter.taskId || v.taskId === filter.taskId)
  );
  let matches = inScope;
  if (filter.member) {
    const byId = inScope.filter((row) => row.values.actorId === filter.member);
    matches = byId.length ? byId : inScope.filter((row) => row.values.actor === filter.member);
    if (new Set(matches.map((row) => JSON.stringify([row.values.provider, row.values.actorId || ""]))).size > 1) {
      throw Error("成员署名不唯一，请使用账号 ID 筛选，或不筛选成员并逐条核对身份。");
    }
  }
  matches.reverse().sort(newest);

  // Only include entries on this page. Use internal row IDs rather than editable
  // event numbers for joins and pagination. A correction is history, not a second milestone.
  const groups = new Map<string, Row[]>();
  for (const row of matches) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const offset = filter.offset ?? 0;
  const page = matches.slice(offset, offset + 15);
  // The previous effective implementation may be outside the reporting period,
  // by a teammate, or under another task on the same feature page.
  const previous = new Map<string, Row>();
  const last = new Map<string, Row>();
  for (const row of events
    .filter((row) => row.values.pageId && row.values.current && !row.values.corrects)
    .sort((a, b) => newest(b, a))) {
    const prior = last.get(row.values.pageId);
    if (prior) previous.set(row.id, prior);
    last.set(row.values.pageId, row);
  }
  function implementation(row: Row) {
    if (!row.values.current || row.values.corrects) return undefined;
    const prior = previous.get(row.id);
    const before = String(prior?.values.current ?? "");
    const after = String(row.values.current);
    return {
      previousEventId: prior ? trim(prior.values.eventId) : null,
      before: prior ? trim(before, 600) : null,
      after: trim(after, 600),
      truncated: before.length > 600 || after.length > 600
    };
  }
  function latestCorrection(row: Row) {
    const visited = new Set<string>();
    while (corrections.has(row.id) && !visited.has(row.id)) {
      visited.add(row.id);
      row = corrections.get(row.id)!;
    }
    return row;
  }
  function render() {
    const ids = new Set(page.map((row) => row.id));
    return Array.from(new Set(page.map(groupKey)), (key) => {
      const group = groups.get(key)!;
      const selected = group.find((row) => !row.values.corrects) ?? group[0];
      const latest = selected.values;
      const linked = taskById.get(latest.taskLink?.[0])?.values;
      const task = linked?.pageId === latest.pageId && linked?.taskId === latest.taskId ? linked : undefined;
      return {
        taskId: trim(latest.taskId),
        task: trim(task?.task || latest.task),
        module: trim(latest.module),
        pageId: trim(latest.pageId),
        owner: trim(task?.owner),
        ownerId: trim(task?.ownerId),
        currentStatus: trim(task?.status),
        currentBlocker: trim(task?.blocker),
        latestInPeriod: trim(latest.summary),
        next: trim(latest.next),
        latestCorrectedSummary: corrections.has(selected.id)
          ? trim(latestCorrection(selected).values.summary)
          : undefined,
        entries: group
          .filter((row) => ids.has(row.id))
          .map((row) => {
            const e = row.values;
            const corrected = corrections.has(row.id) ? latestCorrection(row).values : undefined;
            return {
              id: trim(e.eventId),
              at: trim(e.at),
              actor: trim(e.actor),
              actorId: trim(e.actorId),
              provider: trim(e.provider),
              kind: trim(e.kind),
              summary: trim(e.summary),
              details: trim(e.details),
              next: trim(e.next),
              verification: trim(e.verification),
              blocker: trim(e.blocker),
              evidence: trim(e.evidence, 3600),
              corrects: trim(e.corrects),
              confirmed: e.confirmed === true,
              implementation: implementation(row),
              ...(corrected
                ? {
                    correctedBy: trim(corrected.eventId),
                    correction: {
                      at: trim(corrected.at),
                      actor: trim(corrected.actor),
                      actorId: trim(corrected.actorId),
                      summary: trim(corrected.summary),
                      verification: trim(corrected.verification),
                      evidence: trim(corrected.evidence, 3600)
                    }
                  }
                : {}),
              artifacts: (outputs.get(row.id) ?? []).slice(0, 8).map(({ values: a }) => ({
                name: trim(a.name),
                version: trim(a.version),
                reference: trim(a.reference, 512)
              }))
            };
          })
      };
    });
  }
  let results = render();
  // Stay below the MCP response budget even for long evidence and artifacts.
  while (page.length > 1 && Buffer.byteLength(JSON.stringify(results)) > 320 * 1024) {
    page.length = Math.ceil(page.length / 2);
    results = render();
  }
  const correctionCount = matches.filter((row) => row.values.corrects).length;
  return {
    revision: snapshot.project.revision,
    resourceId: target.resourceId,
    timezone: "Asia/Shanghai",
    taskCount: groups.size,
    eventCount: matches.length,
    milestoneCount: matches.length - correctionCount,
    correctionCount,
    tasks: results,
    nextOffset: offset + page.length < matches.length ? offset + page.length : null
  };
}
