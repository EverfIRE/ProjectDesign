import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, link, writeFile, mkdir, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { connect } from "./mcp.mjs";
import { configuration, loadConfig } from "../src/config.mjs";
import { saveFile, withInput } from "../src/files.mjs";

const projectId = "Pdemo";
const password = "test-only-password";
const token = "t".repeat(43);
const project = { id: projectId, name: "Test", revision: 8, pages: [], documents: [], resources: [] };

async function temp(t) {
  const root = await mkdtemp(path.join(tmpdir(), "luojian-stdio-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("luojian-stdio-"));
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function service(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const payload = Buffer.concat(parts);
    const body = req.headers["content-type"] === "application/json" ? JSON.parse(payload) : payload;
    const request = { route: req.url, method: req.method, headers: req.headers, body };
    requests.push(request);
    const { status = 200, value, headers } = respond(request, requests.length);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(value ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, env: { LUOJIAN_URL: "http://127.0.0.1:" + server.address().port } };
}

test("installable stdio server negotiates tools, omits secrets and limits credentials to the configured project", async t => {
  const { requests, env } = await service(t, ({ route }) => {
    if (route.endsWith("/join")) return { value: { token, project, role: "editor", nickname: "Test" } };
    if (route.endsWith("/actions")) return { value: { revision: 9, applied: true, result: {}, project } };
    if (route.endsWith("/operations")) return { value: { revision: 8, dryRun: true, result: {}, project } };
    return { status: 409, value: { code: "STALE_REVISION", message: password + token, revision: 10 } };
  });
  const { client, raw, call } = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: password });
  const { tools } = await client.listTools();
  assert.equal(tools.length, 30);
  for (const name of ["preview_changes", "apply_changes", "read_project", "set_access", "save_file", "publish_form"]) {
    const entry = tools.find(t => t.name === name);
    assert.ok(entry.inputSchema.properties.projectId);
    assert.equal(entry.annotations.readOnlyHint, ["preview_changes", "read_project"].includes(name));
  }
  assert.equal((await raw("join_project", { projectId, url: env.LUOJIAN_URL })).isError, true);
  assert.equal((await raw("join_project", { projectId: "../escape" })).isError, true);
  await call("join_project", { projectId: "Other" }, "PROJECT_SCOPE");
  await call("read_project", { projectId }, "JOIN_REQUIRED");
  assert.equal(requests.length, 0);
  const session = await call("join_project", { projectId });
  assert.equal(requests[0].headers.authorization, undefined);
  assert.equal(requests[0].body.password, password);
  const change = { projectId, expectedRevision: 8, requestId: "tx" };
  const ops = [{ kind: "resource:board-edit", expectedRevision: 8, remove: [], upsert: [], resourceId: "board" }];
  await call("preview_changes", { ...change, ops });
  assert.deepEqual(requests[1].body, { expectedRevision: 8, requestId: "tx", dryRun: true, ops });
  assert.equal(requests[1].headers.authorization, "Bearer " + token);
  await call("apply_changes", { ...change, ops, action: "page.create" }, "INPUT");
  const args = { steps: [{ action: "future.action", args: { extra: 1 } }] };
  await call("apply_changes", { ...change, action: "project.batch", args });
  assert.deepEqual(requests[2].body, { action: "project.batch", args, requestId: "tx", expectedRevision: 8, dryRun: false });
  const error = await call("read_project", { projectId }, "STALE_REVISION");
  assert.equal(error.revision, 10);
  assert.equal(requests.length, 4);
  const output = JSON.stringify([session, error, tools, await call("connection")]);
  assert.ok(!output.includes(password) && !output.includes(token));
});

test("server readers cannot edit, change policy, publish or issue secondary writes", async t => {
  const { requests, env } = await service(t, () => ({ value: { role: "reader", token, project } }));
  const { call } = await connect(t, env);
  await call("join_project", { projectId });
  await call("apply_changes", { projectId, expectedRevision: 8, requestId: "edit", action: "trash.empty" }, "READ_ONLY");
  await call("set_access", { projectId, accessMode: "open", expectedRevision: 8 }, "READ_ONLY");
  await call("update_service", { projectId, service: "plugin-rules", body: {} }, "READ_ONLY");
  await call("publish_form", { projectId, resourceId: "r", tableId: "t", viewId: "v", expectedShareId: null,
    expectedSettingsRevision: null, action: "publish" }, "READ_ONLY");
  await call("delete_project", { projectId, expectedRevision: 8, requestId: "delete", confirmName: "Test" }, "READ_ONLY");
  assert.equal(requests.length, 1);
});

test("a placeholder session nickname allows reads but cannot stamp a project edit", async t => {
  const { requests, env } = await service(t, ({ route }) => ({
    value: route.endsWith("/join") ? { project, role: "editor", nickname: "访客", token } : { project }
  }));
  const { call } = await connect(t, env);
  await call("join_project", { projectId });
  await call("apply_changes", { projectId, expectedRevision: 8, requestId: "edit", action: "trash.empty" }, "NICKNAME_REQUIRED");
  await call("read_project", { projectId });
  assert.equal(requests.length, 2);
});

test("borrowed session is checked by the server and never retried on revocation", async t => {
  const { requests, env } = await service(t, (_, n) => n === 1 ? { value: { project } } :
    { status: 401, value: { code: "AUTH_REQUIRED", message: "revoked" } });
  const { call } = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_SESSION_TOKEN: token });
  assert.equal((await call("join_project", { projectId })).role, "server-checked");
  await call("apply_changes", { projectId, action: "trash.empty", expectedRevision: 8, requestId: "x" }, "AUTH_REQUIRED");
  await call("read_project", { projectId }, "JOIN_REQUIRED");
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.headers.authorization === "Bearer " + token && !r.route.includes(token)));
});

test("refuses redirects and ambiguous or insecure local configuration", async t => {
  const destination = await service(t, () => ({}));
  const { env } = await service(t, () => ({ status: 307, headers: { location: destination.env.LUOJIAN_URL } }));
  const { call } = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: password });
  await call("join_project", { projectId }, "TRANSPORT");
  assert.equal(destination.requests.length, 0);
  for (const url of ["http://example.org", "file:///local", "https://user:pw@example.org", "https://test/?token=x"]) {
    assert.throws(() => configuration({ url }));
  }
  assert.throws(() => configuration({ password }));
  await assert.rejects(loadConfig({ LUOJIAN_PASSWORD: password }));
  const root = await temp(t);
  const configFile = path.join(root, "profile.json");
  await writeFile(configFile, "\uFEFF" + JSON.stringify({ url: "https://example.invalid", projectId, password }));
  const saved = await loadConfig({ LUOJIAN_CONFIG: configFile, ...env });
  assert.equal(saved.url, "https://example.invalid");
  assert.equal(saved.password, password);
});

test("exchange directory rejects links, out-of-scope paths, overwrites and partial downloads", async t => {
  const dir = await temp(t);
  const fileRoot = path.join(dir, "exchange");
  await mkdir(fileRoot);
  const config = { fileRoot, configFile: path.join(dir, "config.json") };
  await writeFile(config.configFile, "{}");
  for (const file of ["..", "../config.json", "a:b", ".private", "folder\\file", "/outside", "C:\\data", "NUL.txt"]) {
    await assert.rejects(withInput(config, file, f => f.size), /plain filename/);
  }
  await link(config.configFile, path.join(fileRoot, "linked.json"));
  await assert.rejects(withInput(config, "linked.json", f => f.json()), /without links/);
  await assert.rejects(saveFile({ ...config, fileRoot: dir }, "bad", () => {}), /outside/);
  await assert.rejects(saveFile(config, "existing", () => { throw Error("network"); }), /network/);
  assert.deepEqual(await readdir(fileRoot), ["linked.json"]);
  const saved = await saveFile(config, "test.txt", () => new Response("verified"));
  assert.equal(saved.size, 8);
  await assert.rejects(saveFile(config, "test.txt", () => new Response("wrong")), { code: "EEXIST" });
  assert.equal(await readFile(path.join(fileRoot, "test.txt"), "utf8"), "verified");
});
