import { z } from "zod";
import { key, Problem } from "./config.mjs";
import { slice, part, object, project, revision } from "./content.mjs";
import { withInput } from "./files.mjs";

const policy = {
  accessMode: z.enum(["protected", "public-read", "open", "wps"]),
  setEditorPassword: z.boolean().optional().describe("Use locally configured newPassword. Required for new password-protected projects."),
  readerPasswordMode: z.enum(["set", "clear"]).optional().describe("For protected mode only. Set uses newReaderPassword. Omit to preserve."),
};
const create = { name: z.string().min(1), ...policy };
const ticket = { importId: z.string().regex(/^i_[a-f0-9]{32}$/) };

export function registerProjects(tool, client) {
  const config = client.config;
  tool("connection", "Report local configuration and joined project IDs without credentials or network access.", {}, () => client.status());
  tool("workspace", "List server projects and workspace ID, or inspect health and enabled extensions.", {
    view: z.enum(["workspace", "health", "plugins"]).default("workspace"), ...slice
  }, async ({ view, ...range }, signal) => {
    const value = await client.request("v1/" + view, { signal });
    return part(client, value, range);
  });
  tool("join_project", "Join a project using local authorization. For MCP_LOGIN_PENDING show loginUrl to the user and call join_project again after browser approval. Never request passwords or cookies.", project,
    ({ projectId }, signal) => client.join(projectId, signal), "session");
  tool("logout_project", "Only on explicit request, revoke the saved browser grant for this project and profile role and forget the in-memory session. Does not change explicit profile credentials.", project,
    ({ projectId }, signal) => client.browser.logout(projectId, signal), "write");
  tool("open_example", "Open or initialize the server example for the private local demoKey.", {}, async (_, signal) => {
    client.writable();
    if (!config.demoKey) throw new Problem("DEMO_KEY", "Configure a private 64-character hexadecimal demoKey.");
    client.requireNickname();
    return client.accept(await client.request("v1/workspace/demo", {
      method: "POST", body: { key: config.demoKey, nickname: config.nickname }, signal
    }));
  }, "write");
  tool("create_project", "Create a server project. Optional initial content. Passwords come only from the local profile.", {
    ...create, home: object.optional(), pages: z.array(object).optional(),
    resources: z.array(object).optional(), documents: z.array(object).optional()
  }, async (input, signal) => {
    client.writable();
    const { name, home, pages, resources, documents } = input;
    if (input.accessMode !== "wps") client.requireNickname();
    return client.accept(await client.request("v1/projects", { method: "POST", signal, identity: true,
      body: { name, home, pages, resources, documents, nickname: config.nickname, ...client.policy(input) } }));
  }, "write");
  tool("set_access", "Change non-WPS access. Manage WPS members only from the local server administration page. Invalidates existing sessions. Use only for an explicit access change.", {
    ...project, expectedRevision: revision, ...policy
  }, async (input, signal) => {
    const { projectId, expectedRevision } = input;
    const result = await client.project(projectId, "/access", { write: true, method: "PUT", signal,
      body: { expectedRevision, ...client.policy(input) } });
    return client.accept(result, projectId);
  }, "write");
  tool("delete_project", "Move the named project and media to server trash. Requires an explicit deletion request and exact current name.", {
    ...project, requestId: key, expectedRevision: revision, confirmName: z.string().min(1),
    expectedAssetIds: z.array(z.string().regex(/^a_[a-f0-9]{32}$/)).optional()
  }, async ({ projectId, ...body }, signal) => {
    const result = await client.project(projectId, "", { method: "DELETE", body, write: true, signal });
    if (result.deleted) client.sessions.delete(projectId);
    return result;
  }, "write");

  function authorization(importId) {
    const token = client.imports.get(importId);
    if (!token) throw new Problem("NO_IMPORT", "No such import in this process.");
    return token;
  }
  tool("prepare_import", "Stream a Luojian ZIP from fileRoot to the server for validation before creating a new project.", {
    file: z.string()
  }, async ({ file }, signal) => {
    client.writable();
    const { importId, token, summary, expiresAt } = await withInput(config, file, f =>
      client.request("v1/project-imports", { method: "POST", binary: f.stream(), signal,
        headers: { "content-type": "application/zip", "content-length": String(f.size) } }));
    client.imports.set(importId, token);
    return { importId, summary, expiresAt };
  }, "write");
  tool("import_status", "Inspect a pending import or recover its session after a lost commit response.", ticket, async ({ importId }, signal) => {
    const { result, ...info } = await client.request("v1/project-imports/" + importId, { token: authorization(importId), identity: true, signal });
    return { ...info, ...(result && { result: client.accept(result) }) };
  }, "session");
  tool("commit_import", "Restore the validated ZIP into a new project with its own access policy.", {
    ...ticket, ...create
  }, async (input, signal) => {
    client.writable();
    if (input.accessMode !== "wps") client.requireNickname();
    const result = await client.request("v1/project-imports/" + input.importId + "/commit", {
      token: authorization(input.importId), identity: true, method: "POST", signal,
      body: { name: input.name, nickname: config.nickname, ...client.policy(input) }
    });
    return client.accept(result);
  }, "write");
  tool("discard_import", "Discard a staged ZIP import.", ticket, async ({ importId }, signal) => {
    client.writable();
    const result = await client.request("v1/project-imports/" + importId, {
      token: authorization(importId), signal, method: "DELETE"
    });
    client.imports.delete(importId);
    return result;
  }, "write");
}
