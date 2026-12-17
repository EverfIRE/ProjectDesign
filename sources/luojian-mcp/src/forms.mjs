import { z } from "zod";
import { id, key, Problem } from "./config.mjs";
import { object, project, slice, part } from "./content.mjs";
import { fileChunks, withInput } from "./files.mjs";

const target = { ...project, resourceId: id, tableId: key, viewId: key };
const route = "/smart-form-publication";

export function registerForms(tool, client) {
  tool("form_status", "Inspect publication, review fields and revision guards of a smart table form.", {
    ...target, ...slice
  }, async ({ projectId, resourceId, tableId, viewId, ...range }, signal) =>
    part(client, await client.project(projectId, route, {
      legacy: true, method: "POST", body: { action: "status", resourceId, tableId, viewId }, signal
    }), range));

  tool("publish_form", "Publish, update or disable a form after reviewing form_status. Use null guards for first publication. Include approved output/link revisions when required.", {
    ...target, action: z.enum(["publish", "disable"]), settings: object.optional(),
    expectedShareId: z.string().nullable(), expectedSettingsRevision: z.string().nullable()
  }, ({ projectId, settings, ...fields }, signal) => client.project(projectId, route, {
    legacy: true, method: "POST", body: { ...settings, ...fields }, write: true, signal
  }), "write");

  // Acquire the form ticket and its paired cookie together and discard both after use.
  async function fill({ projectId, resourceId, tableId, viewId, shareId }, suffix, options, signal) {
    const result = await client.project(projectId, route, {
      legacy: true, method: "POST", body: { action: "ticket", resourceId, tableId, viewId }, raw: true, signal
    });
    const { fillTicket, shareId: activeId } = await result.json();
    const binding = result.headers.getSetCookie().map(v => v.split(";")[0])
      .find(v => /^lw_smart_form_browser_[\w-]+=[\w-]{43}$/.test(v));
    if (!binding || !/^sft_[\w-]{43}$/.test(fillTicket) || activeId !== shareId) {
      throw new Problem("FORM_CHANGED", "Recheck the publication and current share ID.");
    }
    return client.request(`smart-forms/${projectId}/${shareId}${suffix}`, {
      ...options, headers: { ...options.headers, cookie: binding }, token: fillTicket, identity: true, signal
    });
  }

  const form = { ...target, shareId: z.string().regex(/^sf_[a-f0-9]{48}$/) };
  tool("read_form", "Read a published form and its schemaRevision, or preview values before submitting.", {
    ...form, preview: object.optional(), ...slice
  }, async (input, signal) => part(client, await fill(input, input.preview ? "/preview" : "",
    input.preview ? { method: "POST", body: input.preview } : {}, signal), input));

  tool("submit_form", "Submit the approved answers and optional exchange files to this published form.", {
    ...form, schemaRevision: z.string(), values: object, requestId: key,
    files: z.array(z.object({ file: z.string(), questionId: key, mime: z.string() }).strict()).optional()
  }, async (input, signal) => {
    client.session(input.projectId, true);
    const { schemaRevision, values, requestId, files } = input;
    const body = { schemaRevision, values, requestId };
    if (!files?.length) return fill(input, "/submissions", { method: "POST", body }, signal);

    const metadata = [];
    for (const { file, questionId, mime } of files) {
      const size = await withInput(client.config, file, f => f.size);
      metadata.push({ name: file, questionId, mime, size });
    }
    async function* stream() {
      const json = Buffer.from(JSON.stringify({ ...body, files: metadata }));
      const prefix = Buffer.alloc(4);
      prefix.writeUInt32BE(json.length);
      yield prefix;
      yield json;
      for (const { name, size } of metadata) {
        yield* fileChunks(client.config, name, size);
      }
    }
    return fill(input, "/submissions", { method: "POST", binary: stream(),
      headers: { "content-type": "application/vnd.wenshu.smart-form-submission" } }, signal);
  }, "write");
}
