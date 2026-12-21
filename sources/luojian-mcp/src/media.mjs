import { z } from "zod";
import { key, Problem } from "./config.mjs";
import { markdownMetadata, markdownPath, markdownTarget, object, project, revision, part, slice } from "./content.mjs";
import { saveFile, withInput } from "./files.mjs";
import { normalized } from "./organization.mjs";

const assetId = z.string().regex(/^a_[a-f0-9]{32}$/);
const file = z.string().min(1).describe("Plain filename in the configured fileRoot");
const upload = { ...project, file, requestId: key };

export function registerMedia(tool, client) {
  tool("upload_asset", "Stream a local attachment, including images, GIF or video. Reference the returned asset in a separate content edit.", {
    ...upload, name: z.string().optional(), mime: z.string().optional()
  }, async ({ projectId, file, requestId, name, mime }, signal) => {
    client.session(projectId, true);
    return withInput(client.config, file, async f => {
      const filename = name ?? file;
      const { assets } = await client.project(projectId, "/assets", { signal });
      const matches = assets.filter(item => normalized(item.name) === normalized(filename));
      if (matches.length) {
        const [asset] = matches;
        if (matches.length === 1 && asset.name === filename && asset.size === f.size &&
            (!mime || mime === asset.mime) && assetId.safeParse(asset.id).success) {
          // Older uploads expose the digest only as a strong ETag.
          const digest = await f.digest();
          const etag = asset.sha256 ? '"' + asset.sha256 + '"' :
            (await client.project(projectId, "/assets/" + asset.id, { method: "HEAD", raw: true, signal })).headers.get("etag");
          if (etag === '"' + digest + '"') return { asset, deduplicated: true };
        }
        throw new Problem("EXISTING_ASSET", "已有同名附件，请核对引用后用 replace_asset 原位更新。", {
          assetIds: matches.slice(0, 8).map(item => item.id)
        });
      }
      return client.project(projectId, "/assets", {
        write: true, method: "POST", binary: f.stream(), query: { name: filename }, signal,
        headers: { "content-type": mime ?? "application/octet-stream", "content-length": String(f.size), "idempotency-key": requestId }
      });
    });
  }, "write");
  tool("replace_asset", "Replace an existing asset in place. Sends the expected project revision and SHA-256 of the new bytes.", {
    ...upload, assetId, expectedRevision: revision, mime: z.string().optional()
  }, async ({ projectId, file, requestId, assetId, expectedRevision, mime }, signal) => {
    client.session(projectId, true);
    return withInput(client.config, file, async f => {
      const sha256 = await f.digest();
      return client.project(projectId, "/assets/" + assetId, {
        write: true, method: "PUT", binary: f.stream(), signal, headers: {
          "content-type": mime ?? "application/octet-stream", "content-length": String(f.size),
          "idempotency-key": requestId, "x-expected-revision": String(expectedRevision), "x-asset-sha256": sha256
        }
      });
    });
  }, "write");
  tool("cleanup_assets", "Remove only listed unreferenced assets. The service rechecks references.", {
    ...project, ids: z.array(assetId).min(1).max(4096)
  }, ({ projectId, ids }, signal) => client.project(projectId, "/assets/cleanup", {
    method: "POST", signal, body: { ids }, write: true, legacy: true
  }), "write");
  tool("parse_file", "Parse a spreadsheet or mind map from fileRoot before importing content.", {
    ...project, file, kind: z.enum(["spreadsheets", "mindmaps"]), ...slice
  }, async ({ projectId, file, kind, ...range }, signal) => {
    client.session(projectId);
    return withInput(client.config, file, async f => part(client, await client.project(projectId, "/" + kind + "/parse", {
      method: "POST", binary: f.stream(), signal, query: { filename: file },
      headers: { "content-type": "application/octet-stream", "content-length": String(f.size) }
    }), range));
  });
  tool("save_file", "Download a ZIP backup, asset, JSON, Markdown, spreadsheet or PNG to a new file in downloadRoot. For spreadsheet and screenshot supply the matching API body.", {
    ...project, file: z.string().min(1).describe("Plain filename, without a path"),
    kind: z.enum(["backup", "asset", "json", "markdown", "spreadsheet", "screenshot"]),
    ...markdownTarget, atRevision: revision.optional().describe("Markdown only. Reject a different or unavailable revision."),
    assetId: assetId.optional(), body: object.optional()
  }, async ({ projectId, kind, scope, id, atRevision, assetId, file, body }, signal) => {
    client.session(projectId);
    if ((kind === "asset") !== Boolean(assetId) || (["spreadsheet", "screenshot"].includes(kind)) !== Boolean(body)) {
      throw new Problem("INPUT", "Check assetId and body for the requested output kind.");
    }
    if (kind === "markdown") {
      const route = markdownPath(scope, id);
      return saveFile(client.config, file, () => client.project(projectId, route, { signal, raw: true }),
        response => markdownMetadata(response, projectId, atRevision));
    }
    if (scope !== undefined || id !== undefined || atRevision !== undefined) {
      throw new Problem("INPUT", "Use scope, id and atRevision only for Markdown.");
    }
    const route = { backup: "/export", asset: "/assets/" + assetId, json: "/export.json",
      spreadsheet: "/spreadsheets/export", screenshot: "/render/screenshot.png" }[kind];
    return saveFile(client.config, file, () => client.project(projectId, route, {
      signal, raw: true, body, method: body ? "POST" : "GET", query: kind === "asset" ? { download: 1 } : undefined
    }));
  }, "write");
}
