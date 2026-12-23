import type { EvidenceDocs } from "./documented-plan.js";
import { declaredDirectory, normalized, placement, stableId, stem, titleVariants } from "../../../luojian-mcp/src/organization.mjs";
import { hash } from "./state.js";
import { pagePath, trackerData, type Task } from "./tracker.js";
import { actorId, clip, history, line, signature } from "./tracker-history.js";
import type { Progress, ProjectData, Snapshot, Step, Target } from "./types.js";

type Data = ReturnType<typeof trackerData>;
const same = (a: unknown, b: unknown) => hash(a) === hash(b);
export const periodic = (path: string[]) => path.some(s => /^(周报|月报|季报|季度报告|年报|周总结|月总结|季度总结|年度总结)$/.test(s));
const md = (s: string, n = 300) => clip(line(s), n).replace(/[\\[\]*_~`<>]/gu, "\\$&");
function documentPage(project: ProjectData, id: string) {
  const page = project.pages.find(p => p.id === id);
  if (!page || page.archived || (page.kind && page.kind !== "document") || !Array.isArray(page.blocks))
    throw Error("关联知识页不存在、已归档或不是普通文档，请核对原件。");
  pagePath(project, id);
  return page;
}

export function knowledgeContext(project: ProjectData, id: string) {
  let path: string[] | undefined;
  const page = project.pages.find(p => p.id === id);
  const summary = clip(page?.summary ?? "");
  try {
    documentPage(project, id);
    path = pagePath(project, id);
    if (periodic(path) || declaredDirectory(project, path)) throw Error();
    placement(project, { page, title: page.title,
      kinds: page.blocks.some((b: any) => b.type === "diagram") ? ["document", "graph"] : ["document"] });
    return { pageId: id, path, summary };
  } catch {
    return { pageId: id, path: path ?? null, summary, issue: "原知识页不可用或与项目目录规则冲突，请核对原件。" };
  }
}

export function resolveKnowledge(project: ProjectData, data: Data, target: Target, event: Progress, linked: string[]) {
  const k = event.knowledge;
  if (!k && !target.knowledgePageId && !linked.length) return;
  const { system, title } = k ?? {};
  let directory = k?.directory;
  const routes = data.policy.routes;
  const routeOptions = routes.filter(r => (!system || normalized(r.system) === normalized(system)) &&
    (!directory || same(r.directory, directory)));
  let id = k?.pageId ?? target.knowledgePageId;
  if (target.knowledgePageId && id !== target.knowledgePageId) throw Error("知识页与当前模块绑定不一致。");
  if (!id && !title) {
    if (linked.length > 1) throw Error("任务关联多个知识页，请指定本次更新的 pageId。");
    id = linked[0];
  }
  const names = titleVariants(project, title ?? event.task, ["page", "document"]);
  for (const route of routeOptions) if (route.prefix) names.add(normalized(route.prefix + (title ?? event.task)));
  if (!id) {
    const matches = project.pages.filter(p => names.has(normalized(p.title)));
    if (matches.length > 1) throw Error("有多个同名知识页，请按原页面 ID 指定。");
    if (matches.length) id = matches[0].id;
    else if (project.pages.some(p => [...names].some(t => stem(t) === stem(p.title))))
      throw Error("已有相似知识页，请核对原页面，不能另建副本。");
    else if (linked.length) throw Error("当前任务已有知识页，请按原页面 ID 核对归属。");
  }
  const page = id && documentPage(project, id);
  if (page) {
    if (title && !names.has(normalized(page.title))) throw Error("知识页标题与原件不一致。");
    if (data.referenceIds.includes(page.id)) throw Error("任务表页面不能作为知识页面。");
    const path = pagePath(project, page.id).slice(0, -1);
    if (directory && !same(directory, path)) throw Error("知识页与指定目录不符。");
    directory = path;
  }
  let base = page?.title ?? title ?? event.task;
  if (routes.length) {
    const choices = routeOptions.filter(r => (!directory || same(directory, r.directory)) &&
      (!page || !r.prefix || base.startsWith(r.prefix)));
    if (choices.length !== 1) throw Error("请按项目声明指定唯一知识归属系统和目录。");
    const rule = choices[0];
    directory = rule.directory;
    if (rule.prefix && !base.startsWith(rule.prefix)) base = rule.prefix + base;
  } else if (system) {
    if (!directory) {
      const paths = new Set<string>((project.aiRules?.placements ?? [])
        .filter((r: any) => r.kind === "document" && r.path?.split("/")[0] === system).map((r: any) => r.path));
      if (paths.size !== 1) throw Error("此系统未唯一指定知识目录，请提供完整目录或已有页面 ID。");
      directory = [...paths][0].split("/");
    }
    if (directory[0] !== system) throw Error("指定的系统与知识目录不一致。");
  }
  if (!page && !directory && !project.aiRules?.placements?.some((r: any) => r.kind === "document" && r.path))
    throw Error("新知识页需要明确的所属目录。");
  const route = placement(project, {
    title: base, page: page || undefined, directory,
    kinds: page?.blocks.some((b: any) => b.type === "diagram") ? ["document", "graph"] : ["document"]
  });
  if (periodic(route.path) || !route.path.length || declaredDirectory(project, [...route.path, route.title]))
    throw Error("研发知识不能覆盖目录或周期报告，请指定主责系统的知识页。");
  const pageId = id || stableId("page", project.id, route.parentId, normalized(route.title));
  if (!page && project.pages.some(p => p.id === pageId || stem(p.title) === stem(route.title)))
    throw Error("已有同名、移位或归档知识页，请核对原件。");
  return { ...route, pageId };
}

export function hasBacklink(page: any, target: Target, row: Task) {
  const ref = target.tracker!.tableId + " / " + row.id + "）";
  return page?.blocks.some((b: any) => b.type === "pageLink" && b.pageId === target.pageId) &&
    page.blocks.some((b: any) => b.type === "markdown" && b.content.includes(ref) && b.content.includes(md(row.key)));
}

const stamp = /\n\n\[keeper-([a-f0-9]{20})-(\d+)-([a-f0-9]{20})\]: #$/u;
const suffix = /(?:^|\n)【研发动态】[^\n]*$/u;
const summaryId = "pdk_rollup";
const knowledgeId = (target: Target, row: Task) => stableId("note", target.resourceId, target.tracker!.tableId, row.owner, row.taskId);

export function pageSteps(snapshot: Snapshot, target: Target, data: Data, row: Task, event: Progress,
  route: ReturnType<typeof resolveKnowledge>, reasons: string[], docs?: EvidenceDocs) {
  const { project } = snapshot;
  const steps: Step[] = [...(route?.steps ?? [])];
  // Stage newly required ancestors so both branches of a shared path are
  // summarized once and the complete mutation can be previewed atomically.
  const view = { ...project, pages: project.pages.concat(steps.map(s => s.args)) };
  const created = new Map(steps.map(s => [s.args.id, s.args]));
  const at = Date.parse(event.at);
  const author = actorId(snapshot);
  const affected = new Map<string, Set<string>>();
  function ancestorsOf(childId: string) {
    const path = pagePath(view, childId);
    let child = view.pages.find(p => p.id === childId);
    for (let i = 1; i < path.length; i++) {
      const parent = documentPage(view, child.parentId);
      if (!affected.has(parent.id)) affected.set(parent.id, new Set());
      affected.get(parent.id)!.add(child.id);
      child = parent;
    }
  }
  function link(page: any, dest: string) {
    if (page.blocks.some((b: any) => b.type === "pageLink" && b.pageId === dest)) return;
    const id = stableId("link", page.id, dest);
    if (page.blocks.some((b: any) => b.id === id)) throw Error("既有知识反链已改变，请检查。");
    if (created.has(page.id)) page.blocks.push({ type: "pageLink", id, pageId: dest });
    else steps.push({ action: "block.add", args: { id, pageId: page.id, type: "pageLink", targetPageId: dest } });
  }

  function update(page: any, id: string, body: string, summaryText: string) {
    const matches = page.blocks.filter((b: any) => b.id === id);
    const old = matches[0];
    if (matches.length > 1 || old && old.type !== "markdown") throw Error("知识页或目录的受管块有冲突。");
    const previous = page.summary ?? "";
    const marker = stamp.exec(old?.content ?? "");
    const tail = previous.match(suffix)?.[0]?.trim() ?? "";
    if (old) {
      if (!marker || signature([old.content.slice(0, marker.index), tail]) !== marker[3])
        reasons.push("知识摘要或目录总结已有人工修改");
      if (marker && Number(marker[2]) > at) {
        if (id !== summaryId && !old.content.includes(data.table.id + " / " + row.id))
          throw Error("知识页已有较新的动态，不能回退摘要，请核对原任务行。");
        return;
      }
      if (marker && marker[1] !== author) reasons.push("更新其他成员维护的摘要");
    } else if (tail) reasons.push("现有页面已有其他研发摘要");
    if (page.updatedBy && page.updatedBy !== snapshot.actor.nickname)
      reasons.push("更新其他成员最近维护的页面");
    const dynamic = "【研发动态】" + clip(line(summaryText), 240);
    const summary = [previous.replace(suffix, ""), dynamic].filter(Boolean).join("\n");
    if (summary.length > 1000) throw Error("人工摘要与研发动态合计过长，已保留原文。");
    // An unused Markdown reference definition is invisible to readers.
    const content = body + `\n\n[keeper-${author}-${at}-${signature([body, dynamic])}]: #`;
    if (created.has(page.id)) {
      page.summary = summary;
      page.blocks.push({ type: "markdown", id, content });
      return;
    }
    if (previous !== summary) steps.push({ action: "page.update", args: { pageId: page.id, patch: { summary } } });
    if (!old) steps.push({ action: "block.add", args: { pageId: page.id, type: "markdown", id, content } });
    else if (old.content !== content)
      steps.push({ action: "block.update", args: { pageId: page.id, blockId: id, patch: { content } } });
  }

  if (route) {
    if (!view.pages.some(p => p.id === route.pageId)) {
      const args = { id: route.pageId, parentId: route.parentId, title: route.title, blocks: [] };
      view.pages.push(args);
      created.set(args.id, args);
      steps.push({ action: "page.create", args });
    }
    const page = documentPage(view, route.pageId);
    const k = event.knowledge;
    const records = data.rows.filter(r => r.id !== row.id && r.owner === row.owner &&
      r.taskId === row.taskId && r.knowledge.includes(page.id)).concat(row);
    const references = records.map(r => `- ${md(r.key)} （${data.table.id} / ${r.id}）`);
    const prior = records.flatMap(r => history(r).entries).filter(e => !e.corrects && e.at < event.at)
      .sort((a,b) => b.at.localeCompare(a.at));
    const current = event.current || prior.find(e => e.current)?.current;
    const scope = k?.scope || prior.find(e => e.scope)?.scope;
    const rationale = k?.rationale || prior.find(e => e.rationale)?.rationale;
    const impact = k?.impact || prior.find(e => e.impact)?.impact;
    const sections = [
      `## ${md(row.task)}`, current && md(current, 1600),
      scope && "适用范围　" + md(scope, 800),
      rationale && "依据与取舍　" + md(rationale, 1100),
      impact && "影响　" + md(impact, 800),
      "最近变更　" + md(event.summary), "验证　" + md(event.verification, 600),
      "证据　" + (docs ? event.evidence.map(v => docs.links.get(v) ?? md(v, 350)).join(" · ") : md(event.evidence.join(" · "), 900)),
      event.blocker && "阻塞　" + md(event.blocker), event.next && "下一步　" + md(event.next),
      "关联任务行\n" + references.join("\n")
    ];
    const body = sections.filter(Boolean).join("\n\n");
    update(page, knowledgeId(target, row), body, row.task + " · " + (current || event.summary));
    link(page, target.pageId);
    ancestorsOf(page.id);
  }
  // Other linked documents may carry unrelated design text. If they
  // predate the integration, propose only a reviewed backlink, never a
  // second copy of the new knowledge section.
  for (const pageId of row.knowledge) {
    if (route?.pageId === pageId) continue;
    const page = documentPage(view, pageId);
    if (hasBacklink(page, target, row)) continue;
    placement(view, { page, title: page.title, kinds: ["document"] });
    if (data.referenceIds.includes(pageId) || periodic(pagePath(view, pageId)) || declaredDirectory(view, pagePath(view, pageId)))
      throw Error("已有任务关联包含非知识页面，请核对关联。");
    reasons.push("为其他关联知识页补充任务反链");
    link(page, target.pageId);
    const ref = data.table.id + " / " + row.id;
    if (!page.blocks.some((b: any) => b.type === "markdown" && b.content.includes(ref))) {
      const blockId = stableId("ref", pageId, target.resourceId, data.table.id, row.id);
      if (page.blocks.some((b: any) => b.id === blockId)) throw Error("已有任务反链被更改，请核对。");
      steps.push({ action: "block.add", args: { pageId, type: "markdown", id: blockId,
        content: `关联任务　${md(row.key)} （${ref}）` } });
    }
    ancestorsOf(page.id);
  }
  for (const pageId of data.referenceIds) ancestorsOf(pageId);
  for (const [id, children] of affected) {
    const page = documentPage(view, id);
    placement(view, { page, title: page.title, kinds: ["document"] });
    const links = view.pages.filter(p => !p.archived && p.parentId === id)
      .sort((a, b) => Number(children.has(b.id)) - Number(children.has(a.id)))
      .slice(0, 24).map(p => `[[${p.id}|${line(p.title).replace(/[[\]|]/gu, " ")}]]`);
    const changed = view.pages.filter(p => children.has(p.id)).map(p => p.title).join("、");
    const text = `${changed} · ${row.taskId} · ${row.status} · ${event.summary}`;
    const body = [
      `## 当前结论\n\n${md(page.title)} 下的 ${md(changed)} 更新了 ${md(row.task)}（${md(row.status)}）。`,
      `## 最近变更\n\n${event.corrects ? "更正历史记录 · " : ""}${md(event.summary, 180)} · ${md(event.verification, 120)}`,
      `## 风险与阻塞\n\n${md(event.blocker || (event.kind === "blocker" ? event.summary : "本次未报告新增阻塞"), 160)}`,
      `## 下一步\n\n${md(event.next || row.next || "尚未记录", 160)}`,
      `## 子页面\n\n${links.join(" · ")}`
    ].join("\n\n");
    update(page, summaryId, body, text);
  }
  return steps;
}
