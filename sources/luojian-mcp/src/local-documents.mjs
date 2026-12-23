import path from "node:path";
import { homedir } from "node:os";
import { open, lstat, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { placement, stableId, normalized, attachmentName } from "./organization.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const textFormats = new Set("md markdown mdown mdx txt json jsonl jsonc yaml yml toml csv tsv rst xml adoc asciidoc org tex ini".split(" "));
const binary = new Set("pdf png jpg jpeg gif webp bmp doc docx dotx rtf ofd xls xlsx xltx ppt pptx ppsx potx dwg dxf obj fbx ma mb mp3 wav flac mp4 webm ogg mov".split(" "));
const refused = /(?:^|[/._-])(?:node_modules|credentials?|secrets?|private|passwords?|keys?|tokens?|cookies?|\.env|id_rsa|ssh|sensitive|敏感|机密|保密|个人信息|vault|auth|keystore|appsettings|config|settings|luojian-mcp|project-design-keeper)(?=$|[/._-])|\.(?:env|pem|key|pfx|crt|der|p12|kdbx|db|sqlite|bak|zip|exe|dll|uasset|umap|bin|log)$/iu;
const sensitive = /-----BEGIN [^-]*PRIVATE KEY|(?:api[-_ ]?key|password|passwd|secret|authorization|cookie|token|密码|密钥|令牌)["']?\s*[:=：]\s*["']?[^\s"'\]]|\bbearer\s+[\w.-]+|\b(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-zA-Z0-9_-]{12,}|https?:\/\/[^/"\s]+:[^/"\s]+@|[?&](?:sig|signature|access_token|token|api_key|x-amz-signature)=|(?:机密|保密|身份证|个人信息|客户名单)|\b1[3-9]\d{9}\b|[\w.+-]+@[\w.-]+\.\w+/iu;
const assetKind = ext => ext === "pdf" ? "pdf" :
  /^(png|jpe?g|gif|webp|bmp)$/.test(ext) ? "image" :
  /^(mp4|webm|mov)$/.test(ext) ? "video" : /^(ma|mb|obj|fbx)$/.test(ext) ? "model" : "file";
const maxText = 256 * 1024, maxBytes = 32 * 1024 * 1024;
const validId = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

// A path in server data must never become a directory grant. Read only
// explicitly referenced, regular, unlinked files under a host-selected root.
async function readDocument(root, relative, limit) {
  if (!root || root === homedir() || root === path.dirname(root) || refused.test(relative)) return;
  let file = root;
  const parts = relative.split("/");
  for (const [index, part] of parts.entries()) {
    if (!part || /^[. ]|[. ]$|[:*?"<>|\x00-\x1f]/u.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) return;
    file = path.join(file, part);
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || index < parts.length - 1 && !stat.isDirectory()) return;
  }
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > limit || await realpath(file) !== file) return;
  const handle = await open(file, "r");
  try {
    const after = await handle.stat();
    if (after.ino !== before.ino || after.dev !== before.dev || after.size !== before.size ||
        after.nlink !== 1 || await realpath(file) !== file) return;
    const bytes = Buffer.alloc(before.size);
    const read = await handle.read(bytes, 0, bytes.length, 0);
    const end = await handle.stat();
    if (read.bytesRead === bytes.length && end.size === before.size && end.mtimeMs === before.mtimeMs) return bytes;
  } finally { await handle.close(); }
}

function asText(bytes, ext) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const text = new TextDecoder(encoding, { fatal:true }).decode(bytes).replace(/\r\n?/g, "\n");
  if (!text.trim() || text.length > 90000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text) || sensitive.test(text)) return;
  if (["md","markdown","mdown"].includes(ext)) return text;
  // Preserve original numbers, ordering and whitespace (especially JSON).
  const fence = "`".repeat(Math.max(3, ...Array.from(text.matchAll(/`+/g), m => m[0].length + 1)));
  if (fence.length > 128) return;
  return fence + (["json","xml","csv","tsv","yaml","toml","ini"].includes(ext) ? ext : "text") + "\n" + text + "\n" + fence;
}

// One pass over the proposed Markdown only. Skip fenced examples, existing
// wiki links, URLs and globs. Do not follow links inside an imported document.
const reference = /!?\[([^\]\n]{0,300})\]\((?:<([^>\n]+)>|([^()\s]+))\)|`([^`\n]{1,900})`|(?<![^\s（(：:，,·])((?:\.\/)?[\p{L}\p{N}_-][\p{L}\p{N}_./\\-]{0,750}\.[a-zA-Z0-9]{1,12})(?=$|[\s）,，。；;、)·])/gu;
function relativeName(raw, root, directory) {
  let name;
  try { name = decodeURIComponent(raw.replace(/\\([_*])/gu, "$1")).replaceAll("\\", "/"); }
  catch { return; }
  if (name.startsWith("file://")) name = name.slice(7).replace(/^\/(?=[a-z]:\/)/iu,"");
  if (/^(?:https?:|mailto:|#|\/\/)/iu.test(name)) return;
  for (const base of [root,directory]) {
    if (root && base && name.startsWith(base.replaceAll("\\", "/") + "/")) {
      name = name.slice(base.length + 1);
      break;
    }
  }
  name = name.replace(/^\.\//u, "");
  if (!/\.[a-z0-9]{1,12}$/iu.test(name) || name.length > 800 || /[:*?<>|#\x00-\x1f]/u.test(name) ||
      name.split("/").some(part => !part || part.startsWith("."))) return;
  return name;
}

function markdownTargets(change, project, requestId) {
  let index = 0;
  const targets = [], pages = new Map(project.pages.map(p => [p.id,p]));
  const visit = step => {
    if (step?.action === "project.batch") { if (Array.isArray(step.args?.steps)) step.args.steps.forEach(visit); return; }
    const a = step?.args ?? step;
    if (!a) return;
    const type = step.action ?? step.kind;
    if (type === "page.create" || type === "page:add") {
      const p = step.action ? a : a.page;
      if (!p || (p.kind && p.kind !== "document") || !Array.isArray(p.blocks)) return;
      if (!p.id && requestId && p.blocks.some(b=>b?.type==="markdown" && typeof b.content==="string" && /\.[a-z0-9]{1,12}\b/i.test(b.content)))
        p.id=stableId("page",project.id,requestId,index++);
      if (p.id) pages.set(p.id,p);
      for (const block of p.blocks) if (block?.type === "markdown") targets.push({ block, pageId:p.id });
    } else if (type === "import.markdown" && a.targetPageId && typeof a.source === "string") {
      targets.push({ block:a, pageId:a.targetPageId, key:"source" });
    } else if (type === "block.add" || type === "block:add") {
      const block = step.action ? a : a.block;
      if (block?.type === "markdown") targets.push({ block, pageId:a.pageId });
    } else if (type === "block.update" || type === "block:update") {
      const old = pages.get(a.pageId)?.blocks?.find?.(b => b?.id === (step.action ? a.blockId : a.id));
      if (old?.type === "markdown" && a.patch && old.content !== a.patch.content)
        targets.push({ block:a.patch, pageId:a.pageId, previous:old.content });
    }
  };
  if (Array.isArray(change.ops)) change.ops.forEach(visit); else visit(change);
  return { targets, pages };
}

export function mayReference(change) {
  return markdownTargets(change, { pages:[] }).targets.some(t => typeof t.block[t.key ?? "content"] === "string" && /\.[a-z0-9]{1,12}\b/i.test(t.block[t.key ?? "content"])) ||
    (change.ops ?? (Array.isArray(change.args?.steps) ? change.args.steps : [change])).some(s => /^(block[.:]update)$/.test(s?.action ?? s?.kind) &&
      typeof (s.args ?? s)?.patch?.content === "string" && /\.[a-z0-9]{1,12}\b/i.test((s.args ?? s).patch.content));
}

async function importer(project, pages, directory, {assets=false,exchangeOnly=false,exclude=[],markdownResources=false}) {
  const notes = [], uploads = [], additions = [];
  let root = directory && await realpath(directory).catch(() => undefined);
  const denied = new Set();
  for (const file of exclude.filter(Boolean)) {
    const absolute = path.resolve(root || ".", file);
    const canonical = await realpath(absolute).catch(() => absolute);
    denied.add(canonical.toLowerCase());
    if (exchangeOnly && path.isAbsolute(file) && path.dirname(canonical) === root) root = undefined;
  }
  if (root && /(?:^|[/\\])\.(?:config|ssh|aws|gnupg|codex)(?:[/\\]|$)/i.test(root)) root = undefined;
  const cache = new Map();
  let remaining = maxBytes, textLeft = 512 * 1024;
  async function importFile(name, pageId) {
    if (cache.has(name)) return cache.get(name);
    const filename = path.posix.basename(name);
    const ext = filename.split(".").at(-1).toLowerCase();
    const isAsset = binary.has(ext);
    if (cache.size >= 24) return;
    const result = { source:name, outcome:"relative" };
    if (!isAsset && !textFormats.has(ext)) {
      if (notes.length < 32) notes.push(result);
      return;
    }
    notes.push(result);
    cache.set(name,null);
    if (!root || !validId.test(pageId) || !pages.has(pageId) || isAsset && !assets ||
        (exchangeOnly && name.includes("/")) || denied.has(path.resolve(root,name).toLowerCase())) return;
    const bytes = await readDocument(root, name, isAsset ? remaining : Math.min(maxText,textLeft,remaining)).catch(() => undefined);
    if (!bytes) return;
    remaining -= bytes.length;
    let content;
    if (!isAsset) {
      textLeft -= bytes.length;
      try { content = asText(bytes, ext); } catch { return; }
      if (!content) return;
    }
    const sha = digest(bytes);
    const markdownFile = markdownResources && ["md","markdown","mdown"].includes(ext)
      ? {name:filename,sha256:digest(content)} : undefined;
    if (markdownFile) {
      const key = s => s.normalize("NFKC").trim().toLowerCase();
      const same = [...pages.values()].filter(p=>p.markdownFile && key(p.markdownFile.name)===key(filename));
      const prior = same.find(p=>!p.archived && p.id!==pageId && p.markdownFile.sha256===markdownFile.sha256);
      if (prior) {
        Object.assign(result,{outcome:"reuse",pageId:prior.id});
        cache.set(name,prior.id);
        return prior.id;
      }
      if (same.length) {
        result.reason = "同名资料内容有变化或已归档，请在资料库确认后再引用";
        return;
      }
    }
    const id = stableId("source",project.id,name);
    const blockId = stableId("source",id,sha);
    const old = pages.get(id);
    if (old) {
      if (old.archived || old.id === pageId || !old.blocks?.some(b => b.id === blockId &&
        (isAsset ? b.assetId || b.content?.includes?.("/assets/") : b.content === content))) {
        result.reason = "原件已变化或归档，保留路径以便核对";
        return;
      }
      Object.assign(result,{outcome:"reuse",pageId:id});
    } else {
      let route, uploadName;
      const base = filename.replace(/[\[\]|]/gu," ").slice(0,120);
      const view = {...project,pages:[...pages.values()]};
      // At a project's depth limit keep the source beside its referring
      // page. Never select a different branch or invent a new top-level page.
      const parent = pages.get(pageId);
      const choices = [pageId];
      if (parent.parentId && project.aiRules?.maxDepth) choices.push(parent.parentId);
      for (const parentId of choices) {
        try {
          const place = title => placement(view,{title,parentId,kinds:["document"]});
          let candidate = place(base);
          if (view.pages.some(p=>p.parentId===parentId&&normalized(p.title)===normalized(candidate.title)))
            candidate = place(base+" · "+id.slice(-6));
          if (isAsset) {
            uploadName = attachmentName(view,filename,assetKind(ext),[...candidate.path,candidate.title]);
            if (!uploadName) continue;
          }
          route = candidate;
          break;
        } catch { /* No valid placement under this parent. */ }
      }
      if (!route) { result.reason="当前目录或命名规则不允许导入"; return; }
      const block = {id:blockId,type:"markdown",content:content ?? ("待导入附件 · "+filename)};
      const child = {id,...(markdownFile?{markdownFile}:{}),title:route.title,parentId:route.parentId,summary:"来源文件 · "+filename,blocks:[block]};
      if (isAsset) uploads.push({name:uploadName,ext,sha,bytes,block});
      additions.push(child);
      pages.set(id,child);
      Object.assign(result,{outcome:isAsset?"asset":"page",pageId:id,parentId:route.parentId,bytes:bytes.length,sha256:sha});
    }
    cache.set(name,id);
    return id;
  }
  return {root, importFile, notes, uploads, additions};
}

// Evidence strings are file names, never Markdown instructions. Only the
// host-bound checkout and the explicit evidence list may supply file contents.
export async function resolveEvidence(project, pageId, evidence, directory, markdownResources=false) {
  const pages = new Map(project.pages.map(p => [p.id,p]));
  const {root,importFile,additions} = await importer(project,pages,directory,{
    markdownResources, exclude:[process.env.LUOJIAN_CONFIG,process.env.LUOJIAN_CA_FILE]
  });
  const links = new Map();
  for (const item of evidence) {
    const name = relativeName(item,root,directory);
    if (!name || !textFormats.has(path.posix.extname(name).slice(1).toLowerCase())) continue;
    const id = await importFile(name,pageId);
    if (id) links.set(item, "[["+id+"|"+path.posix.basename(name).replace(/[\[\]|]/gu," ")+"]]");
  }
  return {links,steps:additions.map(args=>({action:"page.create",args}))};
}

export async function resolveDocuments(project, original, directory, options = {}) {
  const change = structuredClone(original);
  const {targets, pages} = markdownTargets(change, project, options.requestId);
  const {root,importFile,notes,uploads,additions} = await importer(project,pages,directory,options);
  let rewritten = false;
  for (const {block,pageId,previous,key="content"} of targets) {
    if (typeof block[key] !== "string" || !block[key] || block.id?.startsWith?.("lj_source_")) continue;
    const lines = block[key].split("\n");
    let fence;
    for (const [i,line] of lines.entries()) {
      const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
      if (fence) {
        if (marker && marker[0]===fence[0] && marker.length>=fence.length && !line.trim().slice(marker.length)) fence=null;
        continue;
      }
      if (marker) { fence=marker;continue; }
      if (/^(?: {4}|\t)/u.test(line) || !line.includes(".")) continue;
      let cursor=0, output="";
      for (const match of line.matchAll(reference)) {
        const raw=match[2]??match[3]??match[4]??match[5];
        if (previous?.includes?.(raw) || /^(?:https?:|mailto:|#|\/\/)/iu.test(raw)) continue;
        const name=relativeName(raw,root,directory);
        if (!name) continue;
        const ext = path.posix.extname(name).slice(1).toLowerCase();
        if (match[5] && !textFormats.has(ext) && !binary.has(ext)) continue;
        const id=await importFile(name,pageId);
        const label=(match[1]||path.posix.basename(name)).replace(/[\[\]|]/gu," ").trim();
        const value=id ? "[["+id+"|"+label+"]]" : raw!==name || match[2] || match[3] ? "`"+name+"`" : match[0];
        output+=line.slice(cursor,match.index)+value;
        cursor=match.index+match[0].length;
      }
      if (cursor) lines[i]=output+line.slice(cursor);
    }
    const next = lines.join("\n");
    if (block[key] !== next) { block[key] = next; rewritten = true; }
  }
  let payload=change;
  if (additions.length) {
    if (change.ops) {
      // Unlike page.create, the raw operations API takes fully formed pages.
      const timestamp = options.timestamp ?? new Date().toISOString();
      change.ops.push(...additions.map(page=>({kind:"page:add",page:{...page,createdAt:timestamp,updatedAt:timestamp}})));
    }
    else {
      const steps=change.action==="project.batch"?change.args.steps:[change];
      steps.push(...additions.map(args=>({action:"page.create",args})));
      payload={action:"project.batch",args:{steps}};
    }
  }
  return {payload:rewritten ? payload : original,notes,uploads};
}
