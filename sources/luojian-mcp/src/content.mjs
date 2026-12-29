import { z } from "zod";
import { createHash } from "node:crypto";
import { id, key, Problem } from "./config.mjs";
import { overview, writingGuide } from "./client.mjs";
import { withInput } from "./files.mjs";
import { normalizeChange, normalizeMarkdown } from "./markdown.mjs";
import { mayReference, resolveDocuments } from "./local-documents.mjs";
import { changesStructure, checkDuplicates, planPage, readSnapshot } from "./organize-writes.mjs";

export const object = z.record(z.string(), z.unknown());
export const revision = z.number().int().nonnegative();
export const project = { projectId: id };
export const query = z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])).optional();
export const slice = {
  pointer: z.string().regex(/^(\/.*)?$/).optional().describe("JSON Pointer into the response, e.g. /resource/board/elements"),
  offset: revision.optional().describe("Character offset for a large JSON response"),
  length: revision.min(1).max(40000).optional(),
  atRevision: revision.optional().describe("Reject a different or unavailable revision when continuing a read")
};

function select(value, pointer) {
  if (!pointer) return value;
  for (const step of pointer.slice(1).split("/")) {
    const field = step.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!value || typeof value !== "object" || !Object.hasOwn(value, field)) {
      throw new Problem("POINTER", "JSON Pointer does not match this response.");
    }
    value = value[field];
  }
  return value;
}

function checkRevision(revision, atRevision) {
  if (atRevision !== undefined && revision !== atRevision) {
    throw new Problem("STALE_REVISION", "Re-read from offset 0.", { revision });
  }
}

export function part(client, value, { pointer, offset = 0, length = 24000, atRevision } = {}) {
  checkRevision(value.revision, atRevision);
  const data = select(value, pointer);
  const text = client.sanitize(data);
  const meta = { projectId: value.projectId, revision: value.revision };
  if (!offset && text.length <= length) return pointer ? { ...meta, data } : value;
  const next = Math.min(text.length, offset + length);
  return { ...meta, offset, total: text.length, nextOffset: next < text.length ? next : null,
    jsonChunk: text.slice(offset, next) };
}

// v1.22 accepts this revision-checked native edit even though /catalog omits it.
const board = {
  kind: "resource:board-edit", description: "Single operation only. Upsert complete visualBoard elements. Optional order lists every remaining ID.",
  parameters: { type: "object", required: ["kind", "resourceId", "expectedRevision", "remove", "upsert"],
    properties: { kind: { const: "resource:board-edit" }, resourceId: { type: "string" },
      expectedRevision: { type: "integer" }, remove: { type: "array", items: { type: "string" } },
      upsert: { type: "array", items: { type: "object" } }, order: { type: "array", items: { type: "string" } } } }
};

const supportsMarkdownFiles = data => !!data.actions?.find(a => a.name === "page.create")?.parameters?.properties?.markdownFile;
async function catalog(client, { section, name, ...range }, signal) {
  const route = { schema: "schema.json", openapi: "openapi.json", renderer: "render/status" }[section] ?? "catalog";
  const data = await client.request("v1/" + route, { signal });
  if (section === "schema" || section === "openapi") {
    if (!name) return part(client, { names: Object.keys(data.$defs ?? data.paths) }, range);
    const table = data.$defs ?? data.paths;
    if (Object.hasOwn(table, name)) return part(client, table[name], range);
  } else if (section === "renderer") return data;
  else {
    const { version, limits, actions, operations } = data;
    const extra = operations.some(o => o.kind === board.kind) ? [] : [board];
    if (!name) return part(client, { version, limits, markdownResources:supportsMarkdownFiles(data), actions: actions.map(a => a.name),
      operations: operations.map(o => o.kind), nativeExtensions: extra.map(o => o.kind) }, range);
    const entry = [...actions, ...operations, ...extra].find(a => (a.name ?? a.kind) === name);
    if (entry) {
      // Rich blocks can inline several hundred KB of schemas. Keep all top-level
      // argument names visible and let the caller expand one field at a time.
      if (!range.pointer && !range.offset && !range.length && JSON.stringify(entry).length > 24000) {
        const parameters = { ...entry.parameters, properties: { ...entry.parameters.properties } };
        for (const [name, field] of Object.entries(parameters.properties)) {
          if (JSON.stringify(field).length > 1500) parameters.properties[name] = {
            type: field.type, description: field.description, expandWithPointer: "/parameters/properties/" + name
          };
        }
        return part(client, { ...entry, parameters }, range);
      }
      return part(client, entry, range);
    }
  }
  throw new Problem("UNKNOWN_ENTRY", "List available names without a name filter.");
}

function required(value, name) {
  if (!value) throw new Problem("MISSING_FIELD", "Provide " + name + ".");
  return value;
}

const views = {
  rules: "", overview: "", project: "", home: "/home", pages: "/pages", search: "/search", layout: "/layout",
  resources: "/resources", documents: "/documents", assets: "/assets", access: "/access", export: "/export.json",
  page: "/pages/:id", blocks: "/pages/:id/blocks", block: "/pages/:id/blocks/:blockId",
  backlinks: "/pages/:id/backlinks", markdown: "/markdown", resource: "/resources/:id",
  document: "/documents/:id", analyze: "/documents/:id/analyze", mermaid: "/documents/:id/mermaid"
};

export const markdownTarget = {
  scope: z.enum(["project", "page", "resource", "document"]).optional()
    .describe("Markdown only. Defaults to page. Supply id except for project, which exports the entire project."),
  id: id.optional()
};

export function markdownPath(scope = "page", id) {
  if (scope === "project") {
    if (id !== undefined) throw new Problem("INPUT", "Omit id for project Markdown.");
    return views.markdown;
  }
  return views[scope].replace(":id", () => required(id, "id")) + views.markdown;
}

// Validate the same response that supplies the text or file, before consuming its body.
export async function markdownMetadata(response, projectId, atRevision) {
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const source = response.headers.get("x-wenshu-project-id");
  const header = response.headers.get("x-wenshu-revision");
  // Older page exports omit both headers. Never infer a revision from the session.
  const revision = header === null ? undefined : Number(header);
  try {
    if (type !== "text/markdown" || (header !== null && (!/^\d+$/.test(header) || !Number.isSafeInteger(revision)))) {
      throw new Problem("UNEXPECTED_RESPONSE", "Invalid Markdown response or revision.");
    }
    if (source !== null && source !== projectId) throw new Problem("PROJECT_SCOPE", "Unexpected Markdown project.");
    checkRevision(revision, atRevision);
    return { projectId, revision };
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw error;
  }
}

async function readMarkdown(client, projectId, path, query, { atRevision, ...range }, signal) {
  const session = client.session(projectId);
  const response = await client.project(projectId, path, { query, signal, raw: true });
  const meta = await markdownMetadata(response, projectId, atRevision);
  // Each export has a random transfer key and matching checksums. Keep one export
  // across chunks, but recheck access and revision on every request.
  const key = JSON.stringify([path, query]);
  const snapshots = session.markdownReads ??= new Map();
  const cached = snapshots.get(key);
  if (meta.revision !== undefined && (range.offset || cached?.revision === meta.revision)) {
    await response.body?.cancel();
    if (cached?.revision !== meta.revision) {
      throw new Problem("STALE_REVISION", "Markdown snapshot unavailable. Re-read from offset 0.", meta);
    }
    return part(client, cached, range);
  }
  const text = await response.text().catch(() => { throw new Problem("TRANSPORT", "Markdown transfer interrupted."); });
  const value = { ...meta, text };
  const result = part(client, value, range);
  if (result.nextOffset && meta.revision !== undefined) {
    snapshots.set(key, value);
    if (snapshots.size > 4) snapshots.delete(snapshots.keys().next().value);
  }
  return result;
}

const changes = z.object({
  action: z.string().min(1).optional(), args: object.optional(),
  ops: z.array(object).min(1).optional()
}).strict();

async function change(client, input, dryRun, signal) {
  const { projectId, expectedRevision, requestId, action, args, ops, file, inspect } = input;
  const session = client.session(projectId, true);
  if (file && (action || args || ops)) throw new Problem("INPUT", "Use inline changes or file.");
  const payload = file ? await withInput(client.config, file, f => f.json()) : { action, args, ops };
  const parsed = changes.safeParse(payload);
  if (!parsed.success || Boolean(payload.action) === Boolean(payload.ops) || (payload.ops && payload.args)) {
    throw new Problem("INPUT", "Supply exactly {action,args} or {ops:[...]}.");
  }
  let normalized = normalizeChange(parsed.data);
  const signature = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  // Keep only digests of explicitly requested previews. A duplicate check
  // performed inside apply_changes cannot stand in for the writer's review.
  const fingerprint = signature([expectedRevision, requestId, normalized]);
  const reviewed = !dryRun && session.reviewed?.get(fingerprint) > Date.now();
  const requireReview = () => {
    throw new Problem("AI_PREVIEW_REQUIRED", "请先用 read_project 的 rules 视图核对项目规范，调用 preview_changes 逐条复核后再提交相同请求。", {status:409});
  };
  let documents, documentKey, documentDigest, documentTime, before;
  if (client.referenceRoot && mayReference(normalized)) {
    documentKey = signature([expectedRevision,requestId,normalized]);
    if (dryRun) {
      delete session.documentPreview;
      if (session.lastDocuments?.key === documentKey) delete session.lastDocuments;
    }
    if (!dryRun && session.lastDocuments?.key === documentKey) {
      normalized = session.lastDocuments.payload;
      documents = { notes:session.lastDocuments.notes, uploads:[] };
    } else {
      before = await readSnapshot(client, projectId, signal);
      checkRevision(before.revision, expectedRevision);
      documentTime = session.documentPreview?.key === documentKey
        ? session.documentPreview.timestamp : new Date().toISOString();
      documents = await resolveDocuments(before, normalized, client.referenceRoot, {
        markdownResources:supportsMarkdownFiles(await client.request("v1/catalog",{signal})),
        assets:true, requestId, timestamp:documentTime, exchangeOnly:client.exchangeOnly,
        exclude:[client.config.configFile, client.config.caFile, file]
      });
      normalized = documents.payload;
      documentDigest = signature([documentKey,normalized,documents.notes]);
      if (!dryRun && (documents.notes.some(n => n.pageId) || session.documentPreview?.key === documentKey)
          && session.documentPreview?.digest !== documentDigest) {
        throw new Problem("REFERENCE_PREVIEW_REQUIRED","本机引用或原文已变化，请用相同请求重新预演并核对待导入的文件。");
      }
      if (!dryRun && documents.uploads.length) {
        if (before.aiRules?.instructions?.trim() && !reviewed) requireReview();
        for (const { name, bytes, ext, sha, block } of documents.uploads) {
          const {asset} = await client.project(projectId,"/assets",{
            write:true,method:"POST",signal,binary:bytes,query:{name},
            headers:{"content-type":"application/octet-stream","content-length":String(bytes.length),
              "idempotency-key":"doc_"+signature([name,sha])}
          });
          if (!/^a_[a-f0-9]{32}$/.test(asset?.id) || asset.url !== "/api/projects/"+projectId+"/assets/"+asset.id)
            throw new Problem("UNEXPECTED_RESPONSE","未能核实项目附件，未提交正文。");
          const type = ext === "pdf" ? "pdf" : /^image\//.test(asset.mime) ? "image" : /^video\//.test(asset.mime) ? "video" : null;
          if (type) {
            delete block.content;
            Object.assign(block,{type,url:asset.url,assetId:asset.id,alt:name});
          } else block.content = "["+name.replace(/[\[\]]/g," ")+"]("+asset.url+")";
        }
      }
    }
  }
  const send = preview => client.project(projectId, normalized.action ? "/actions" : "/operations", {
    method: "POST", write: true, signal, body: { ...normalized, expectedRevision, requestId, dryRun: preview }
  });
  let preview;
  const structural = changesStructure(normalized);
  const hasUploads = !!documents?.uploads.length;
  if (structural || (!dryRun && (hasUploads || (session.standard && !reviewed)))) {
    const current = reviewed && !hasUploads ? undefined : before ?? await readSnapshot(client, projectId, signal);
    // A retry after commit must reach the server's receipt lookup. It cannot
    // mutate a newer revision because the original expectedRevision is fixed.
    if (current && (dryRun || current.revision <= expectedRevision)) {
      checkRevision(current.revision, expectedRevision);
      preview = await send(true);
      if (preview.applied !== false || preview.dryRun !== true || preview.projectId !== projectId)
        throw new Problem("UNEXPECTED_RESPONSE", "无法核对工程预演结果。");
      try {
        if (structural) checkDuplicates(current, preview.project, normalized);
        if (!dryRun && !reviewed && (current.aiRules?.instructions?.trim() || preview.editingGuide?.previewRequired))
          requireReview();
      } catch (error) {
        // A read-only round-trip check of an export remains useful. A blocked
        // import never receives a successful preflight and cannot be applied.
        if (!dryRun || !payload.action?.startsWith("import.") || error.details?.code !== "EXISTING_TARGET") throw error;
        preview.blocked = error.details;
      }
    }
  }
  if (!dryRun && documentDigest && documents.notes.length)
    session.lastDocuments = {key:documentKey,payload:normalized,notes:documents.notes};
  const value = dryRun && preview ? preview : await send(dryRun);
  if (dryRun && !value.blocked && value.dryRun === true && value.applied === false &&
      value.revision === expectedRevision && value.projectId === projectId) {
    const seen = session.reviewed ??= new Map();
    seen.set(fingerprint, Date.now() + 300_000);
    while (seen.size > 32) seen.delete(seen.keys().next().value);
    if (value.editingGuide?.aiRules?.instructions?.trim()) session.standard = true;
  }
  if (dryRun && documentDigest && documents.notes.length)
    session.documentPreview = {key:documentKey,digest:documentDigest,timestamp:documentTime};
  const { project: snapshot, result, ...receipt } = value;
  return { ...receipt, result: part(client, result ?? {}),
    ...(documents?.notes.length && {localReferences:documents.notes}),
    ...(inspect && { preview: part(client, { project: snapshot }, { pointer: inspect }) }) };
}

export function registerContent(tool, client) {
  tool("catalog", "List live actions and operations, or get one by exact name. Resolve $defs with schema and routes with openapi.", {
    section: z.enum(["commands", "schema", "openapi", "renderer"]).default("commands"),
    name: z.string().optional(), ...slice
  }, (input, signal) => catalog(client, input, signal));

  tool("read_project", "Before drafting, read rules for the full project writing standard at the current revision. It overrides templates and examples. Then read overview and layout for hierarchy and shared references. Use id for page, document or resource, blockId for one block. Query supports q, tag, archived, parentId. Follow compact resourceId references with resource. For Markdown choose scope and continue with nextOffset and atRevision in the same session.", {
    ...project, view: z.enum(Object.keys(views)).default("overview"), ...markdownTarget, blockId: id.optional(),
    query, ...slice
  }, async ({ projectId, view, scope, id, blockId, query, ...range }, signal) => {
    if (view === "markdown") {
      if (blockId !== undefined) throw new Problem("INPUT", "Markdown does not accept blockId.");
      return readMarkdown(client, projectId, markdownPath(scope, id), query, range, signal);
    }
    if (scope !== undefined) throw new Problem("INPUT", "Use scope only for Markdown.");
    const path = views[view].replace(":id", () => required(id, "id")).replace(":blockId", () => required(blockId, "blockId"));
    const value = await client.project(projectId, path, { query, signal });
    if (["rules","overview","project","layout"].includes(view)) {
      const { editingGuide } = writingGuide(value.project, value.editingGuide);
      client.session(projectId, false).standard = Boolean(editingGuide?.previewRequired);
      if (view === "rules") return part(client, { projectId, revision:value.revision,
        editingGuide:editingGuide ?? { aiRules:null, previewRequired:false } }, { length:40000, ...range });
      if (view === "overview") return part(client, { ...overview(value.project),
        editingGuide:value.editingGuide ?? editingGuide }, range);
    }
    return part(client, value, range);
  });

  tool("plan_page", "Plan a page write under current AI_RULES.json. Reuse existing pages and Markdown blocks. Pass the returned action and args to preview_changes and apply_changes only after inspection. No write for unchanged.", {
    ...project, title: z.string().trim().min(1).max(160),
    pageId: id.optional().describe("Existing target only, never create a replacement for a missing ID"),
    parentId: id.nullable().optional().describe("Omit for automatic placement, null for root"),
    directory: z.array(z.string().trim().min(1).max(160).refine(value => !/[/\\\r\n\t]/u.test(value) &&
      value !== "." && value !== "..")).min(1).max(31).optional().describe("Ancestor titles in order. Use instead of parentId."),
    kind: z.enum(["document", "smartTable", "spreadsheet", "board"]).default("document"),
    resourceId: id.optional(), summary: z.string().max(1000).optional(), markdown: z.string().optional(),
    blockId: id.optional().describe("Stable Markdown block ID. Other blocks are retained."), ...slice
  }, async ({ projectId, pointer, offset, length, atRevision, ...input }, signal) => {
    const snapshot = await readSnapshot(client, projectId, signal);
    checkRevision(snapshot.revision, atRevision);
    const markdown = input.markdown === undefined ? undefined : normalizeMarkdown(input.markdown);
    return part(client, { ...writingGuide(snapshot), ...planPage(snapshot, { ...input, markdown }), revision: snapshot.revision }, { pointer, offset, length });
  });

  const edit = {
    ...project, expectedRevision: revision, requestId: key.describe("Unique per edit. Reuse only for the exact same edit in the same session."),
    ...changes.shape, file: z.string().optional().describe("Exchange filename containing {action,args} or {ops} instead of inline changes")
  };
  tool("preview_changes", "Review the proposed draft against each editingGuide.aiRules requirement and the review summary. Revise and preview again on deviations. Use plan_page for project-aware placement and in-place edits. Markdown references to local documents in the active project are resolved here. Inspect localReferences and proposed child pages before applying the exact same request. Binary attachment bytes are uploaded only on apply.", {
    ...edit, inspect: z.string().regex(/^\/project(\/.*)?$/).optional()
  }, (input, signal) => change(client, input, true, signal));
  tool("apply_changes", "Commit the same request as preview_changes after checking the project standard. Stop on unresolved conflicts. Supports whiteboard deltas and history. Re-read after conflicts. May remove data or run automations.",
    edit, (input, signal) => change(client, input, false, signal), "write");
}
