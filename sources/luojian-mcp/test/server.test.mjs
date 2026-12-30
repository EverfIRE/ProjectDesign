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

// Keep this suite independent from any real default or scoped connections.
const sandbox = await mkdtemp(path.join(tmpdir(), "luojian-test-home-"));
process.env.HOME = process.env.USERPROFILE = sandbox;
test.after(() => rm(sandbox, { recursive: true, force: true }));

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
    const { status = 200, value, text, headers } = respond(request, requests.length);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(text ?? JSON.stringify(value ?? {}));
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
  assert.equal(tools.length, 32);
  assert.equal(tools.find(entry => entry.name === "plan_page").annotations.readOnlyHint, true);
  for (const name of ["preview_changes", "apply_changes", "read_project", "set_access", "save_file", "publish_form", "logout_project"]) {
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

test("routes whiteboard queries through the versioned project API for authorized readers", async t => {
  const route = "/api/v1/projects/" + projectId + "/boards/query";
  const result = { elements: [{ id: "ref", tags: ["参考图"] }], nextOffset: null };
  const { requests, env } = await service(t, (request) => {
    if (request.route.endsWith("/join")) return { value: { token, project, role: "reader", nickname: "Test" } };
    if (request.route !== route || request.method !== "POST") return { status: 404 };
    if (request.body.expectedRevision !== project.revision) {
      return { status: 409, value: { code: "STALE_REVISION", revision: project.revision } };
    }
    return { value: result };
  });
  const { call } = await connect(t, env);
  const body = { pageId: "refs", tags: ["参考图"], expectedRevision: project.revision };
  const query = { projectId, service: "boards/query", body };
  await call("evaluate", query, "JOIN_REQUIRED");
  await call("join_project", { projectId });
  assert.deepEqual(await call("evaluate", query), result);
  assert.equal(requests[1].headers.authorization, "Bearer " + token);
  assert.deepEqual(requests[1].body, body);
  await call("evaluate", { ...query, body: { ...body, expectedRevision: 7 } }, "STALE_REVISION");
});

test("repairs double-escaped Markdown before preview and apply", async t => {
  const { requests, env } = await service(t, ({ route, method, body }) => {
    if (route.endsWith("/join")) return { value: { token, project, role: "editor", nickname: "Test" } };
    if (route === "/api/v1/projects/" + projectId && method === "GET") {
      return { value: { project, revision: project.revision } };
    }
    if (route.endsWith("/actions")) {
      const nextProject = { ...project, pages: [...project.pages, { id: "secondary", title: "二级页面", blocks: [] }] };
      return { value: { project: nextProject, projectId, revision: body.dryRun ? project.revision : project.revision + 1,
        dryRun: body.dryRun, applied: !body.dryRun, result: {} } };
    }
    return { status: 404, value: { code: "NOT_FOUND" } };
  });
  const { call } = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: password });
  await call("join_project", { projectId });
  const change = { projectId, expectedRevision: project.revision, requestId: "escaped-markdown",
    action: "page.create", args: { id: "secondary", title: "二级页面",
      blocks: [{ id: "body", type: "markdown", content: "当前结论\\n\\n## 最近变更\\n内容" }] } };
  await call("preview_changes", change);
  const preview = requests.find((item) => item.route.endsWith("/actions") && item.body.dryRun);
  assert.equal(preview.body.args.blocks[0].content, "当前结论\n\n## 最近变更\n内容");
  await call("apply_changes", change);
  const apply = requests.find((item) => item.route.endsWith("/actions") && !item.body.dryRun);
  assert.equal(apply.body.args.blocks[0].content, "当前结论\n\n## 最近变更\n内容");
});

test("Markdown scopes select fixed routes and never expand an incomplete request to a full export", async t => {
  const root = await temp(t);
  const { requests, env } = await service(t, ({ route }) => route.endsWith("/join")
    ? { value: { role: "reader", token, project } }
    : { text: "# 内容", headers: { "content-type": "text/markdown; charset=utf-8",
      "x-wenshu-project-id": projectId, "x-wenshu-revision": "0" } });
  const { call, raw } = await connect(t, { ...env, LUOJIAN_FILE_ROOT: root });
  const read = { projectId, view: "markdown", atRevision: 0 };
  const save = { projectId, kind: "markdown", atRevision: 0, file: "test.md" };
  await call("save_file", { ...save, scope: "project" }, "JOIN_REQUIRED");
  await call("join_project", { projectId });
  await call("read_project", read, "MISSING_FIELD");
  await call("save_file", { ...save, scope: "resource" }, "MISSING_FIELD");
  await call("read_project", { ...read, scope: "project", id: "intro" }, "INPUT");
  await call("save_file", { ...save, scope: "project", id: "intro" }, "INPUT");
  await call("save_file", { ...save, kind: "json" }, "INPUT");
  await call("read_project", { ...read, view: "page", id: "intro", scope: "page" }, "INPUT");
  assert.ok((await raw("read_project", { ...read, scope: "unknown" })).isError);
  assert.ok((await raw("save_file", { ...save, id: "../other" })).isError);
  assert.equal(requests.length, 1);
  for (const [target, path] of [
    [{ scope: "project" }, ""], [{ id: "intro" }, "/pages/intro"],
    [{ scope: "resource", id: "book" }, "/resources/book"],
    [{ scope: "document", id: "graph" }, "/documents/graph"]
  ]) {
    const result = await call("read_project", { ...read, ...target });
    assert.deepEqual(result, { projectId, revision: 0, text: "# 内容" });
    const saved = await call("save_file", { ...save, ...target, file: (target.scope ?? "page") + ".md" });
    assert.equal(saved.revision, 0);
    assert.equal(saved.projectId, projectId);
    for (const request of requests.slice(-2)) {
      assert.equal(request.method, "GET");
      assert.equal(request.route, "/api/v1/projects/" + projectId + path + "/markdown");
      assert.equal(request.headers.authorization, "Bearer " + token);
    }
  }
  assert.equal(requests.length, 9);
});

test("Markdown continuations keep one export per target and recheck session access", async t => {
  let revoked = false;
  const { env } = await service(t, ({ route }, n) => {
    if (route.endsWith("/join")) return { value: { role: "reader", token, project } };
    if (revoked) return { status: 401, value: { code: "AUTH_REQUIRED", message: "revoked" } };
    return { text: "export " + n + " for " + route, headers: {
      "content-type": "text/markdown", "x-wenshu-project-id": projectId, "x-wenshu-revision": "8" } };
  });
  const { call } = await connect(t, env);
  await call("join_project", { projectId });
  const page = { projectId, view: "markdown", id: "intro", pointer: "/text", atRevision: 8 };
  const first = await call("read_project", { ...page, length: 5 });
  await call("read_project", { ...page, scope: "resource", length: 5 });
  const next = { ...page, offset: first.nextOffset };
  const last = await call("read_project", next);
  assert.equal(JSON.parse(first.jsonChunk + last.jsonChunk), "export 2 for /api/v1/projects/" + projectId + "/pages/intro/markdown");
  await call("join_project", { projectId });
  await call("read_project", next, "STALE_REVISION");
  await call("read_project", { ...page, length: 5 });
  revoked = true;
  await call("read_project", next, "AUTH_REQUIRED");
  await call("read_project", next, "JOIN_REQUIRED");
});

test("Markdown handles legacy pages and rejects unverified revisions, other projects and wrong media types", async t => {
  const root = await temp(t);
  let headers = {};
  const { env } = await service(t, ({ route }) => route.endsWith("/join")
    ? { value: { role: "reader", token, project } }
    : { text: "# 旧页", headers: { "content-type": "text/markdown", ...headers } });
  const { call } = await connect(t, { ...env, LUOJIAN_FILE_ROOT: root });
  await call("join_project", { projectId });
  const read = { projectId, view: "markdown", id: "intro" };
  const save = { projectId, kind: "markdown", id: "intro", file: "intro.md" };
  assert.deepEqual(await call("read_project", read), { projectId, text: "# 旧页" });
  await call("read_project", { ...read, atRevision: 0 }, "STALE_REVISION");
  await call("save_file", { ...save, atRevision: 0 }, "STALE_REVISION");
  for (const [invalid, code] of [
    [{ "x-wenshu-project-id": "Other" }, "PROJECT_SCOPE"],
    [{ "content-type": "text/html" }, "UNEXPECTED_RESPONSE"],
    ...["", "-1", "1.2", "1e2", "9007199254740993"].map(value => [{ "x-wenshu-revision": value }, "UNEXPECTED_RESPONSE"])
  ]) {
    headers = invalid;
    await call("read_project", read, code);
    await call("save_file", save, code);
  }
  assert.deepEqual(await readdir(root), []);
  headers = {};
  assert.equal((await call("save_file", save)).revision, undefined);
  assert.equal(await readFile(path.join(root, save.file), "utf8"), "# 旧页");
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

test("fresh install reports Luojian's local HTTPS address without starting a connection", async t => {
  const home = await temp(t);
  const { call } = await connect(t, { HOME: home, USERPROFILE: home });
  const status = await call("connection");
  assert.equal(status.url, "https://127.0.0.1:3210");
  assert.equal(configuration({}).url, status.url);
  assert.equal(status.scope, "builtin");
  assert.equal(status.hookEnabled, true);
  assert.equal(status.projectId, undefined);
  assert.deepEqual(status.joined, []);
  // Windows can initialize AppData while resolving the desktop nickname.
  // Reading connection status must not initialize plugin state or downloads.
  for (const folder of [path.join(home, ".config", "luojian-mcp"), path.join(home, "Downloads", "Luojian")]) {
    await assert.rejects(readdir(folder), { code: "ENOENT" });
  }
});

test("a new target cannot borrow legacy credentials, private files, cookies or issuer", async t => {
  const home = await temp(t);
  const { requests, env } = await service(t, () => ({ value: { token, project, role: "editor", nickname: "Test" } }));
  const dir = path.join(home, ".config", "luojian-mcp", "profiles");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const legacy = path.join(home, "profile.json");
  await writeFile(legacy, JSON.stringify({
    url: "https://legacy.invalid", password, wpsIdentity: "private_cookie", projectId,
    fileRoot: home, caFile: path.join(home, "unused.crt"), nickname: "Test"
  }));
  const profile = path.join(dir, "overrides.json");
  await writeFile(profile, JSON.stringify({ default: { target: { url: env.LUOJIAN_URL, projectId } } }), { mode: 0o600 });
  const { call, raw } = await connect(t, { HOME: home, USERPROFILE: home, LUOJIAN_CONFIG: legacy });
  const state = await call("connection");
  assert.equal(state.fileRoot, undefined);
  assert.equal(state.authentication, "passwordless");
  assert.equal(state.scope, "default");
  await call("join_project", { projectId });
  assert.equal(requests[0].body.password, undefined);
  assert.equal(requests[0].headers.cookie, undefined);
  await writeFile(profile, "null");
  assert.equal((await raw("join_project", { projectId })).isError, true);
  assert.equal(requests.length, 1);
});

test("credentials formerly bound to implicit localhost never move to the new default", async t => {
  const filename = path.join(await temp(t), "legacy.json");
  await writeFile(filename, JSON.stringify({ projectId, password }));
  const { resolveProfile } = await import("../src/profiles.mjs");
  const { view } = await resolveProfile({}, { LUOJIAN_CONFIG: filename });
  assert.equal(view.effective.url, "https://localhost:3210");
  assert.equal(JSON.stringify(view).includes(password), false);
});
