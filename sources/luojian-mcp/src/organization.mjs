// Pure placement logic shared with Keeper. Paths are arrays of actual ancestors.
// Free-form AI instructions are never evaluated or used to grant access.
import { createHash } from "node:crypto";

export const normalized = value => String(value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
// A suspect suffix is a reason to review, never an identity for overwriting.
export const stem = name => normalized(name)
  .replace(/(?:[ ._-]*(?:副本|备份|拷贝|旧版)(?:[ _-]*\d+)?|[ ._-]+(?:(?:copy|backup|bak|old)(?:[ _-]*\d+)?|v\d+(?:\.\d+)*|20\d\d[-_]?[01]\d[-_]?[0-3]\d)| *\(\d+\))$/u, "")
  .trim();
export const stableId = (kind, ...parts) => "lj_" + kind + "_" +
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);
const within = (actual, path) => path.every((title, i) => actual[i] === title);
const parts = path => path ? path.split("/") : [];
const unique = paths => [...new Map(paths.map(path => [JSON.stringify(path), path])).values()];

export function ancestors(pages, id) {
  const result = [], seen = new Set();
  while (id) {
    const matches = pages.filter(item => item.id === id);
    if (matches.length !== 1 || seen.has(id) || matches[0].archived)
      throw Error("上级页面不存在、已归档或层级异常，请核对目录。");
    result.unshift(matches[0].title.trim());
    seen.add(id);
    id = matches[0].parentId;
  }
  return result;
}

function rulesOf(project) {
  const rules = project.aiRules;
  if (rules && rules.version !== 1) throw Error("无法识别项目 AI 写入规则版本，已停止写入。");
  const { placements = [], rootTitles = [], requiredPaths = [], maxDepth = 0 } = rules ?? {};
  if (![placements, rootTitles, requiredPaths].every(list => Array.isArray(list) && list.length <= 64) ||
      !Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > 32)
    throw Error("项目 AI 写入规则格式无效，请核对项目配置。");
  return { placements, rootTitles, requiredPaths, maxDepth };
}

function options(placements, kinds) {
  return kinds.map(kind => placements.filter(rule => rule.kind === kind))
    .filter(group => group.length);
}

// Generic and type-specific constraints must hold simultaneously. Never join
// unrelated prefixes or silently choose the first of several valid destinations.
function namesFor(groups, base, locations, fixed) {
  const prefixes = new Set(["", ...groups.flat().map(rule => rule.prefix ?? "")]);
  const candidates = new Set([base]);
  if (!fixed) for (const prefix of prefixes) if (!base.startsWith(prefix)) candidates.add(prefix + base);
  const valid = [...candidates].filter(name => groups.every(group => group.some(rule =>
    name.startsWith(rule.prefix ?? "") && (!rule.path || locations.some(path => within(path, parts(rule.path)))))));
  return valid.includes(base) ? [base] : valid;
}

export function attachmentName(project, filename, kind, path) {
  const groups = options(rulesOf(project).placements, [...new Set(["file",kind])]);
  const names = namesFor(groups, filename, [path], false);
  return names.length === 1 ? names[0] : undefined;
}

export function titleVariants(project, title, kinds) {
  const groups = options(rulesOf(project).placements, kinds);
  return new Set([normalized(title), ...groups.flat().map(({ prefix = "" }) =>
    normalized(title.startsWith(prefix) ? title.slice(prefix.length) : prefix + title))]);
}

export function declaredDirectory(project, path) {
  const { rootTitles, requiredPaths, placements } = rulesOf(project);
  return (path.length === 1 && rootTitles.includes(path[0])) ||
    [...requiredPaths, ...placements.map(r => r.path)].some(value => within(parts(value), path));
}

function directories(project, path, summaryRequired, declared) {
  let parentId = null;
  const steps = [];
  for (const [index, title] of path.entries()) {
    const matches = project.pages.filter(p => (p.parentId ?? null) === parentId && normalized(p.title) === normalized(title));
    if (matches.length) {
      const [item] = matches;
      if (matches.length !== 1 || item.archived || item.title.trim() !== title || (item.kind && item.kind !== "document"))
        throw Error("项目目录同名、已归档或类型不符，请指定可用的上级页面。");
      parentId = item.id;
    } else {
      const id = stableId("dir", project.id, path.slice(0, index + 1));
      if (project.pages.some(p => p.id === id)) throw Error("原目录已更名或移动，请核对目录编号。");
      const structural = declared.some(dir => within(dir, path.slice(0, index + 1)));
      if (!structural && !namesFor(options(rulesOf(project).placements, ["page", "document"]),
        title, [path.slice(0, index)], true).length)
        throw Error("拟新建的上级页面不符合项目目录或前缀规则，请使用规定目录。");
      const summary = summaryRequired && !structural
        ? { summary: title + "的页面目录。" } : {};
      steps.push({ action: "page.create", args: { id, title, parentId, blocks: [], ...summary } });
      parentId = id;
    }
  }
  return { parentId, steps };
}

// Existing pages and resources are fixed. A policy change must never move,
// rename or clone them implicitly. Only missing ancestors on the chosen path
// are included in the atomic batch.
export function placement(project, input) {
  const { placements, rootTitles, requiredPaths, maxDepth } = rulesOf(project);
  const { page, kinds, tracker, resource, parentId, directory, defaultDirectory } = input;
  const base = (page?.title ?? input.title).trim();
  const fixed = page ? page.parentId ?? null : parentId;
  if (page && (page.archived || (parentId !== undefined && fixed !== parentId)))
    throw Error("已有页面已归档或上级页面不符，请核对原页面。");
  if (directory && fixed !== undefined && JSON.stringify(ancestors(project.pages, fixed)) !== JSON.stringify(directory))
    throw Error("已有页面与指定目录不符，请核对原页面。");
  const pageGroups = options(placements, ["page", ...kinds]);
  const resourceGroups = tracker ? options(placements, ["resource"]) : [];
  const locations = [];
  if (resourceGroups.length && resource) {
    for (const item of project.pages) {
      if (item.archived || !(item.resourceId === resource.id || item.blocks?.some(b => b.resourceId === resource.id))) continue;
      locations.push(ancestors(project.pages, item.id));
    }
  }
  const paths = [...pageGroups, ...resourceGroups].flat().map(rule => parts(rule.path)).filter(path => path.length);
  const roots = rootTitles.map(title => [title]);
  const directoriesInRules = [...roots, ...requiredPaths.map(parts), ...placements.map(rule => parts(rule.path))];
  const development = /^(开发|研发|开发记录|研发记录|开发跟踪|研发跟踪|开发任务|研发任务|开发进度|研发进度|development)$/iu;
  const preferred = input.development ? directoriesInRules.filter(path => development.test(path.at(-1))) : [];
  const candidates = fixed !== undefined ? [ancestors(project.pages, fixed)] : directory ? [directory] :
    unique([[], ...roots, ...paths, ...preferred]);
  if (fixed === undefined && !directory && defaultDirectory && !paths.length && !roots.length && !preferred.length &&
      !directoriesInRules.some(path => path[0] === base) &&
      (!maxDepth || maxDepth >= 2) && !pageGroups.length && normalized(base) !== normalized(defaultDirectory)) {
    const existing = project.pages.filter(p => !p.parentId && !p.archived &&
      (input.development ? development.test(p.title.trim()) : normalized(p.title) === normalized(defaultDirectory)) &&
      !p.blocks?.some(b => b.id === "pdk_tracking"));
    if (existing.length > 1) throw Error("已有多个可用目录，请明确上级页面。");
    candidates.splice(0, candidates.length, [existing[0]?.title.trim() ?? defaultDirectory]);
  }
  const choices = [];
  for (const path of candidates) {
    if (maxDepth && path.length + 1 > maxDepth) continue;
    const isDirectory = kinds.length === 1 && kinds[0] === "document" &&
      directoriesInRules.some(dir => within(dir, [...path, base]));
    const titles = isDirectory ? [base] : namesFor(pageGroups, base, [path], !!page);
    for (const title of titles) {
      if (rootTitles.length && !rootTitles.includes(path[0] ?? title)) continue;
      if (title.length > 160) continue;
      const names = tracker ? namesFor(resourceGroups, resource?.name ?? tracker, [...locations, [...path, title]], !!resource) : [""];
      for (const name of names) if (name.length <= 120) choices.push({ path, title, name, isDirectory });
    }
  }
  if (!choices.length) throw Error("项目 AI 写入规则与页面目录、前缀、资料引用位置或层级上限冲突，请核对原件与项目规则。");
  // Prefer an already matching title, then an explicit development directory,
  // then the shortest sufficient ancestor when another constraint is redundant.
  let valid = choices;
  if (valid.some(c => c.title === base)) valid = valid.filter(c => c.title === base);
  if (valid.some(c => preferred.some(p => within(c.path, p))))
    valid = valid.filter(c => preferred.some(p => within(c.path, p)));
  valid = valid.filter(c => !valid.some(other => other.path.length < c.path.length && within(c.path, other.path)
    && other.title === c.title && other.name === c.name));
  if (valid.length !== 1) throw Error("项目 AI 写入规则有多个可用目录或前缀，请明确上级页面和名称。");
  const { path, title, name, isDirectory } = valid[0];
  const summaryRequired = !!project.aiRules?.requireSummary && !isDirectory;
  return {
    ...(fixed !== undefined ? { parentId: fixed, steps: [] } : directories(project, path, project.aiRules?.requireSummary, directoriesInRules)),
    path, title, name, summaryRequired
  };
}
