import { Problem } from "./config.mjs";
import { normalizeMarkdown } from "./markdown.mjs";
import { ancestors, declaredDirectory, normalized, placement, stableId, stem, titleVariants } from "./organization.mjs";

export async function readSnapshot(client, projectId, signal) {
  const { project, editingGuide, revision } = await client.project(projectId, "", { signal });
  if (project?.id !== projectId || !Array.isArray(project.pages) || !Number.isSafeInteger(project.revision) ||
      (revision !== undefined && revision !== project.revision)) {
    throw new Problem("PROJECT_SCOPE", "请重新读取目标工程及修订号。");
  }
  return { ...project, aiRules: project.aiRules ?? editingGuide?.aiRules };
}

const candidate = item => ({ id: item.id, name: item.title ?? item.name, parentId: item.parentId, archived: item.archived });
function conflict(items, update) {
  throw new Problem("EXISTING_TARGET", "已有同名原件或疑似副本。请核对 ID，更新原件或复用引用。", {
    update, candidates: items.slice(0, 8).map(candidate)
  });
}

export function planPage(project, input) {
  try {
    return plan(project, input.markdown === undefined ? input : { ...input, markdown: normalizeMarkdown(input.markdown) });
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem("WRITE_PLACEMENT", error.message);
  }
}

function plan(project, input) {
  const { pageId, parentId, directory, kind, summary, markdown, blockId } = input;
  if (directory && parentId !== undefined) throw new Problem("INPUT", "请提供 directory 或 parentId 其中一项。");
  const variants = titleVariants(project, input.title, ["page", kind, ...(kind === "document" ? ["graph"] : [])]);
  const matches = project.pages.filter(p => pageId ? p.id === pageId :
    variants.has(normalized(p.title)) && (parentId === undefined || (p.parentId ?? null) === parentId) &&
      (!directory || JSON.stringify(ancestors(project.pages, p.parentId)) === JSON.stringify(directory)));
  if (pageId && !matches.length) throw new Problem("MISSING_TARGET", "找不到指定的原页面，请检查 ID，不能自动另建。");
  const [page] = matches;
  if (matches.length > 1 || (page && (page.archived || (page.kind ?? "document") !== kind ||
      (input.resourceId && page.resourceId !== input.resourceId)))) conflict(matches, "read_project");
  if ((kind !== "document" && markdown !== undefined) || (kind === "document" && input.resourceId))
    throw new Problem("INPUT", "正文内容用于普通文档，独立资料 ID 用于专用页面。");
  let resourceId = page?.resourceId ?? input.resourceId, resource;
  const type = kind === "board" ? "visualBoard" : kind;
  if (kind !== "document") {
    const names = titleVariants(project, input.title, ["resource"]);
    const originals = (project.resources ?? []).filter(r => resourceId ? r.id === resourceId : names.has(normalized(r.name)));
    if (resourceId && !originals.length) throw new Problem("MISSING_TARGET", "找不到原资料，请检查资料 ID。");
    [resource] = originals;
    if (originals.length > 1 || (resource && (resource.type !== type || resource.archived)))
      conflict(originals, "read_project");
    resourceId = resource?.id;
  }
  const kinds = [kind];
  if (page?.blocks?.some(b => b.type === "diagram")) {
    if (markdown === undefined && page.blocks.every(b => b.type === "diagram")) kinds.pop();
    kinds.push("graph");
  }
  let route;
  try {
    route = placement(project, {
      page, parentId, directory, title: input.title, kinds, resource,
      tracker: kind === "document" ? undefined : input.title,
      defaultDirectory: kind === "document" ? "项目文档" : kind === "board" ? "白板" : "表格"
    });
  } catch (error) {
    throw new Problem("WRITE_PLACEMENT", error.message, { candidates: matches.map(candidate) });
  }
  if (route.summaryRequired && !(summary ?? page?.summary)?.trim())
    throw new Problem("SUMMARY_REQUIRED", "项目要求页面摘要，请提供 summary。");
  const id = page?.id ?? stableId("page", project.id, route.parentId, normalized(route.title));
  const steps = route.steps;
  const block = { id: blockId ?? "lj_markdown", type: "markdown", content: markdown };
  if (!page) {
    const declared = kind === "document" && declaredDirectory(project, [...route.path, route.title]);
    const occupied = project.pages.filter(item => item.id === id || (!declared &&
      (item.parentId ?? null) === route.parentId && stem(item.title) === stem(route.title)));
    if (occupied.length) conflict(occupied, "page.update");
    if (kind !== "document" && !resourceId) {
      resourceId = stableId("resource", project.id, type, normalized(route.name));
      const original = (project.resources ?? []).filter(item => item.id === resourceId || stem(item.name) === stem(route.name));
      if (original.length) conflict(original, "resource.update");
      steps.push({ action: "resource.create", args: { id: resourceId, name: route.name, type } });
    }
    steps.push({ action: "page.create", args: {
      id, kind, title: route.title, parentId: route.parentId, summary, resourceId,
      ...(markdown !== undefined && { blocks: [block] })
    } });
  } else {
    if (summary !== undefined && summary !== page.summary)
      steps.push({ action: "page.update", args: { pageId: id, patch: { summary } } });
    if (markdown !== undefined) {
      const original = page.blocks.find(item => item.id === block.id);
      if (original && (original.type !== "markdown" || original.resourceId)) conflict([page], "block.update");
      if (!original) {
        if (!blockId && page.blocks.length)
          throw new Problem("BLOCK_REQUIRED", "请读取原页面并指定要维护的 Markdown 块 ID，避免追加重复正文。", { pageId: id });
        steps.push({ action: "block.add", args: { pageId: id, ...block } });
      } else if (original.content !== markdown) {
        steps.push({ action: "block.update", args: { pageId: id, blockId: block.id, patch: { content: markdown } } });
      }
    }
  }
  return { projectId: project.id, expectedRevision: project.revision, pageId: id, resourceId: page?.resourceId ?? resourceId,
    path: [...route.path, route.title], outcome: !steps.length ? "unchanged" : page ? "update" : "create",
    ...(steps.length && { action: "project.batch", args: { steps } }) };
}

// For native operations, imports and mixed batches inspect the actual proposed
// final tree. Intermediate collisions during a move/rename are not conflicts.
export function changesStructure({ action, args, ops }) {
  if (ops) return ops.some(op => /^(page|resource|doc):(add|update|move|archive)$/.test(op.kind));
  if (action === "project.batch") return Array.isArray(args?.steps) && args.steps.some(step => step && changesStructure(step));
  return /^(?:(?:page|resource|document)\.(?:create|duplicate|update|move|restore)|smartTable\.create|(?:plot|webgl)\.example\.create|import\..+)$/.test(action);
}

export function checkDuplicates(before, after, payload) {
  if (after?.id !== before.id || !Array.isArray(after.pages)) throw new Problem("UNEXPECTED_RESPONSE", "预演未返回目标工程。");
  const intentional = new Set();
  for (const step of payload.action === "project.batch" ? payload.args.steps : [payload]) {
    if (step.action?.endsWith(".duplicate") && step.args?.id) intentional.add(step.action.split(".")[0] + ":" + step.args.id);
  }
  for (const [collection, type, update] of [
    ["pages", "page", "page.update / block.update"], ["resources", "resource", "resource.update / smartTable.edit"],
    ["documents", "document", "document.update"]
  ]) {
    const prior = new Map((before[collection] ?? []).map(item => [item.id, item]));
    const records = after[collection] ?? [];
    const groups = new Map();
    const name = item => type === "page" ? item.title : item.name;
    for (const item of records) {
      if (!name(item)) continue;
      const key = JSON.stringify([item.parentId ?? null, stem(name(item))]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      for (const item of group) {
        const old = prior.get(item.id);
        if (item.archived || (old && !old.archived && name(old) === name(item) &&
            (old.parentId ?? null) === (item.parentId ?? null))) continue;
        if (intentional.has(type + ":" + item.id) &&
            (!before.aiRules?.uniqueTitles || type !== "page" || !group.some(p => p !== item && normalized(name(p)) === normalized(name(item))))) continue;
        const declared = type === "page" && (!item.kind || item.kind === "document") && before.aiRules &&
          declaredDirectory(before, ancestors(after.pages, item.id));
        const others = group.filter(p => p !== item && (!old || !p.archived) &&
          (!declared || normalized(name(p)) === normalized(name(item))));
        if (others.length) conflict(others, update);
      }
    }
  }
}
