import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "./mcp.mjs";
import { desktopNickname } from "../src/nickname.mjs";

const root = process.env.LUOJIAN_SOURCE;
const source = file => import(pathToFileURL(path.resolve(root, file)).href);
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const bundledServer = path.resolve(import.meta.dirname, "../../../plugins/luojian-mcp/dist/server.cjs");

async function fixture(t, tls = false, address, options = {}) {
  const { createApp } = await source("server/app.js");
  const dir = await mkdtemp(path.join(tmpdir(), "luojian-mcp-test-"));
  const files = path.join(dir, "exchange");
  await mkdir(files);
  const app = await createApp({
    ...options,
    host: address || "127.0.0.1", port: 0, dataDir: path.join(dir, "data"), automationTickMs: 0, tls: tls ? {} : undefined,
    ...(address && {httpAddress:address,httpPort:0}),
    wpsOAuthClient: {
      appId: "fixture", redirectUri: "http://127.0.0.1/api/auth/wps/callback",
      authorizationUrl: state => "https://example.invalid/authorize?state=" + state,
      async exchangeCode(code) { return { accessToken: code, expiresIn: 3600 }; },
      async fetchUser(id) { return { id, companyId: "local", name: "Fixture " + id }; }
    }
  });
  t.after(async () => {
    await app.close();
    assert.equal(path.dirname(dir), path.resolve(tmpdir()));
    assert.ok(path.basename(dir).startsWith("luojian-mcp-test-"));
    await rm(dir, { recursive: true, force: true });
  });
  const url = app.protocol + "://127.0.0.1:" + app.port;
  const env = { LUOJIAN_URL: url, LUOJIAN_FILE_ROOT: files, LUOJIAN_NICKNAME: "MCP test", HOME:dir, USERPROFILE:dir };
  async function login(user) {
    const open = await fetch(url + "/api/auth/wps/start", { redirect: "manual" });
    const state = new URL(open.headers.get("location")).searchParams.get("state");
    const result = await fetch(url + "/api/auth/wps/callback?state=" + state + "&code=" + user,
      { redirect: "manual", headers: { cookie: open.headers.getSetCookie()[0].split(";")[0] } });
    return result.headers.getSetCookie().find(v => v.startsWith("lw_wps_identity=")).split(";")[0].split("=")[1];
  }
  return { files, url, env, login, caFile: app.caPath, fingerprint: app.caFingerprint, app };
}

test("an unconfigured client pairs with Luojian on its standard local HTTPS port", { skip: !root }, async t => {
  const { createApp } = await source("server/app.js");
  const { localHttpsOrigins } = await source("server/windows-local-https.js");
  const { knownCertificate } = await import("../src/server-ca.mjs");
  const home = await mkdtemp(path.join(tmpdir(), "luojian-default-"));
  let app;
  t.after(async () => {
    await app?.close();
    await rm(home, { recursive: true, force: true });
  });
  try {
    app = await createApp({ host: "127.0.0.1", port: 3210, dataDir: path.join(home, "data"), tls: {}, automationTickMs: 0 });
  } catch (error) {
    if (error.code === "EADDRINUSE") return t.skip("Port 3210 is in use. Leave the running server untouched.");
    throw error;
  }
  assert.equal(app.port, 3210);
  const { call } = await connect(t, { HOME: home, USERPROFILE: home });
  const status = await call("connection");
  assert.equal(status.url, localHttpsOrigins("0.0.0.0", app.port)[0]);
  const cert = knownCertificate(status.url, path.join(home, ".config", "luojian-mcp"));
  await assert.rejects(readFile(cert), { code: "ENOENT" });
  const workspace = await call("workspace", { pointer: "/workspaceId" });
  assert.ok(workspace.data);
  assert.equal((await readFile(cert, "utf8")).trim(), (await readFile(app.caPath, "utf8")).trim());
});

test("the LAN browser URL discovers the HTTPS port, then downloads project data over TLS", {skip:!root}, async t=>{
  const { lanAddresses, isLanIPv4 } = await source("server/lan-domain.js");
  const ip=lanAddresses("0.0.0.0").find(entry=>isLanIPv4(entry.address))?.address;
  if (!ip) return t.skip("no LAN adapter");
  const {app,env,files}=await fixture(t,true,ip);
  const {call}=await connect(t,{...env,LUOJIAN_URL:app.lanHttp.url});
  assert.equal((await call("connection")).url,"https://"+ip+":"+app.port);
  const {projectId}=await call("create_project",{name:"附件",accessMode:"open"});
  await writeFile(path.join(files,"input.gif"),gif);
  const {asset}=await call("upload_asset",{projectId,file:"input.gif",requestId:"upload_lan"});
  await call("save_file",{projectId,assetId:asset.id,kind:"asset",file:"output.gif"});
  assert.deepEqual(await readFile(path.join(files,"output.gif")),gif);
});

test("live MCP downloads only the paired public CA, without caFile or system installation", { skip: !root }, async t => {
  const { env, url, fingerprint } = await fixture(t, true);
  const bad = await connect(t, { ...env, LUOJIAN_CA_FINGERPRINT: "00".repeat(32) });
  const refused = await bad.raw("connection", {});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /SHA-256/);
  const paired = await connect(t, { ...env, LUOJIAN_URL: url + "/#sha256=" + fingerprint });
  await paired.call("workspace", {});
  const configured = await connect(t, { ...env, LUOJIAN_CA_FINGERPRINT: fingerprint });
  await configured.call("workspace", {});
});

test("address alone pins the public CA and downloads an authorized file with no upload directory", {skip:!root},async t=>{
  const {env,url,caFile}=await fixture(t,true);
  const addressOnly={LUOJIAN_URL:url,HOME:env.HOME,USERPROFILE:env.HOME};
  const prebound=await connect(t,{...addressOnly,LUOJIAN_PROJECT_ID:"project",LUOJIAN_PASSWORD:"fixture-only"});
  const denied=await prebound.raw("connection",{});
  assert.equal(denied.isError,true);
  assert.match(denied.content[0].text,/未发送工程凭据/);
  const {call}=await connect(t,addressOnly);
  const status=await call("connection");
  const downloads=path.join(env.HOME,"Downloads","Luojian");
  assert.equal(status.downloadRoot,downloads);
  const creator=await connect(t,env);
  const {projectId}=await creator.call("create_project",{name:"Download",accessMode:"open"});
  await call("join_project",{projectId});
  const save={projectId,kind:"json",file:"project.json"};
  await call("save_file",save);
  const saved=JSON.parse(await readFile(path.join(downloads,save.file),"utf8"));
  assert.equal(saved.project?.id ?? saved.id,projectId);
  await call("save_file",save,"EEXIST");
  await call("save_file",{...save,file:"../escape.json"},"INVALID_FILE");
  const named=await connect(t,{...addressOnly,LUOJIAN_NICKNAME:env.LUOJIAN_NICKNAME});
  await named.call("join_project",{projectId});
  await named.call("upload_asset",{projectId,file:save.file,requestId:"upload"},"FILES_DISABLED");
  const again=await connect(t,addressOnly);
  await again.call("workspace",{});
  await again.call("save_file",{...save,file:"missing.json"},"JOIN_REQUIRED");
  const {knownCertificate}=await import("../src/server-ca.mjs");
  const cache=knownCertificate(url,path.join(env.HOME,".config","luojian-mcp"));
  assert.equal((await readFile(cache,"utf8")).trim(),(await readFile(caFile,"utf8")).trim());
  const other=await fixture(t,true);
  await writeFile(cache,await readFile(other.caFile));
  const changed=await connect(t,addressOnly);
  const blocked=await changed.raw("connection",{});
  assert.equal(blocked.isError,true);
  assert.match(blocked.content[0].text,/SHA-256/);
});

test("browser nickname configures the local editor and records the last modifier", {skip:!root}, async t => {
  const { env, url } = await fixture(t);
  const creator = await connect(t, env);
  const {projectId, revision} = await creator.call("create_project", {name:"署名测试", accessMode:"open"});
  const { LUOJIAN_NICKNAME: _, ...local } = env;
  const device = await connect(t, local);
  const defaultNickname = await desktopNickname();
  assert.equal((await device.call("connection")).nickname, defaultNickname ?? null);
  assert.equal((await device.call("join_project", {projectId})).nickname, defaultNickname ?? "访客");
  const change = {projectId, expectedRevision:revision, requestId:"page-new", action:"page.create",
    args:{id:"page", title:"署名测试"}};
  if (defaultNickname) {
    const saved = await device.call("apply_changes", {...change, requestId:"device-page",
      args:{id:"device_page", title:"默认署名"}});
    const { page } = await device.call("read_project", {projectId, view:"page", id:"device_page"});
    assert.equal(page.updatedBy, defaultNickname);
    change.expectedRevision = saved.revision;
  } else {
    await device.call("apply_changes", change, "NICKNAME_REQUIRED");
  }
  await device.call("read_project", {projectId});

  const exported = path.join(env.HOME, "luojian-mcp-nickname.json");
  const importLocal = async nickname => {
    await writeFile(exported, JSON.stringify({format:"luojian-mcp-nickname", nickname}));
    await promisify(execFile)(process.execPath, [bundledServer, "--import-nickname", exported],
      {env:{...process.env, ...local}, windowsHide:true});
  };
  await importLocal("蓝雨");
  const first = await connect(t, {...local, LUOJIAN_NICKNAME:"络简 MCP"});
  assert.equal((await first.call("join_project", {projectId})).nickname, "蓝雨");
  await first.call("preview_changes", change);
  const saved = await first.call("apply_changes", change);
  const page = {projectId, view:"page", id:"page"};
  assert.equal((await first.call("read_project",page)).page.updatedBy, "蓝雨");

  await importLocal("新署名");
  const second = await connect(t, local);
  assert.equal((await second.call("join_project", {projectId})).nickname, "新署名");
  const named = await connect(t, {...local, LUOJIAN_NICKNAME:"项目专用昵称"});
  assert.equal((await named.call("join_project", {projectId})).nickname, "项目专用昵称");
  const result = await second.call("apply_changes", {projectId, expectedRevision:saved.revision,
    requestId:"page-update", action:"page.update", args:{pageId:"page", patch:{title:"第二次编辑"}}});
  assert.equal((await named.call("read_project",page)).page.updatedBy, "新署名");
  const {token} = await (await fetch(url+"/api/v1/projects/"+projectId+"/join", {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({nickname:"已有会话"})
  })).json();
  const borrowed = await connect(t, {...local, LUOJIAN_PROJECT_ID:projectId, LUOJIAN_SESSION_TOKEN:token});
  await borrowed.call("join_project", {projectId});
  await borrowed.call("apply_changes", {projectId, expectedRevision:result.revision,
    requestId:"borrowed-edit", action:"page.update", args:{pageId:"page", patch:{title:"已有会话编辑"}}});
  assert.equal((await second.call("read_project",page)).page.updatedBy, "已有会话");
});

test("live HTTPS: trusted local CA, multi-feature batch, spreadsheet export and table query", { skip: !root }, async t => {
  const { env, caFile } = await fixture(t, true);
  const { call } = await connect(t, { ...env, LUOJIAN_CA_FILE: caFile });
  const { projectId } = await call("create_project", { name: "HTTPS", accessMode: "open" });
  const steps = [
    { action: "home.title", args: { title: "Design" } },
    { action: "document.create", args: { id: "graph", name: "Map" } },
    { action: "node.create", args: { documentId: "graph", id: "start", label: "Start" } },
    { action: "resource.create", args: { id: "plan", type: "spreadsheet", name: "Plan" } },
    { action: "spreadsheet.edit", args: { resourceId: "plan", edit: { kind: "cells", cells: [{ address: "A1", input: "42" }] } } },
    { action: "smartTable.create", args: { id: "tasks", name: "Tasks", tableId: "work",
      fields: [{ id: "item", title: "Item", type: "text" }], records: [{ id: "row", values: { item: "Verify" } }] } },
    { action: "plot.example.create", args: { id: "plot", example: "interference" } },
    { action: "webgl.example.create", args: { id: "scene", example: "galaxy" } },
    { action: "page.create", args: { title: "Dashboard", blocks: [
      { type: "smartTable", resourceId: "tasks" }, { type: "plot", resourceId: "plot" }, { type: "webgl", resourceId: "scene" }
    ] } }
  ];
  const edit = { projectId, action: "project.batch", args: { steps }, requestId: "batch", expectedRevision: 0 };
  assert.equal((await call("preview_changes", edit)).applied, false);
  assert.equal((await call("apply_changes", edit)).revision, 1);
  assert.equal((await call("read_project", { projectId, view: "document", id: "graph" })).document.graph.nodes[0].id, "start");
  const table = await call("evaluate", { projectId, service: "smart-tables/query", body: { resourceId: "tasks" } });
  assert.equal(table.records[0].values.item, "Verify");
  const saved = await call("save_file", { projectId, kind: "spreadsheet", file: "plan.xlsx", body: { resourceId: "plan", format: "xlsx" } });
  assert.ok(saved.size > 0);
  const parsed = await call("parse_file", { projectId, kind: "spreadsheets", file: "plan.xlsx" });
  assert.match(JSON.stringify(parsed), /42/);
});

test("live Markdown reads and downloads share a revision and reject stale continuations", { skip: !root }, async t => {
  const { env, files } = await fixture(t);
  const { call } = await connect(t, env);
  const { projectId, revision } = await call("create_project", { name: "研发工程", accessMode: "open" });
  const steps = [
    { action: "page.create", args: { id: "intro", title: "评审页", blocks: [{ type: "markdown", content: "第一段" }] } },
    { action: "resource.create", args: { id: "plan", type: "spreadsheet", name: "计划表" } },
    { action: "document.create", args: { id: "graph", name: "流程图" } }
  ];
  const { revision: atRevision } = await call("apply_changes", { projectId, expectedRevision: revision,
    requestId: "setup", action: "project.batch", args: { steps } });
  const reader = await connect(t, { ...env, LUOJIAN_ROLE: "reader" });
  assert.equal((await reader.call("join_project", { projectId })).role, "reader");
  const read = { projectId, view: "markdown", atRevision };
  const save = { projectId, kind: "markdown", atRevision };
  for (const [target, title] of [
    [{ scope: "project" }, "研发工程"], [{ scope: "page", id: "intro" }, "评审页"],
    [{ scope: "resource", id: "plan" }, "计划表"], [{ scope: "document", id: "graph" }, "流程图"]
  ]) {
    const result = await reader.call("read_project", { ...read, ...target });
    assert.equal(result.projectId, projectId);
    assert.equal(result.revision, atRevision);
    assert.match(result.text, /<!-- linkweave:transfer/);
    assert.ok(result.text.includes(title));
    const file = target.scope + ".md";
    const receipt = await reader.call("save_file", { ...save, ...target, file });
    const bytes = await readFile(path.join(files, file));
    assert.equal(receipt.projectId, projectId);
    assert.equal(receipt.revision, atRevision);
    assert.match(receipt.contentType, /^text\/markdown/);
    assert.equal(receipt.sha256, createHash("sha256").update(bytes).digest("hex"));
    assert.equal(receipt.size, bytes.length);
    // Each independent export uses a new transfer key. Check the server can
    // restore the original structures, including checksums, without committing.
    assert.ok(bytes.toString().includes(title));
    const preview = await call("preview_changes", { projectId, expectedRevision: atRevision,
      requestId: "verify_" + target.scope, action: "import.markdown", args: { source: bytes.toString() } });
    assert.equal(preview.applied, false);
  }
  const page = { ...read, id: "intro", pointer: "/text" };
  const first = await reader.call("read_project", { ...page, length: 80 });
  assert.equal(first.nextOffset, 80);
  assert.equal(first.revision, atRevision);
  const next = { ...page, offset: first.nextOffset };
  const rest = await reader.call("read_project", next);
  assert.equal(rest.nextOffset, null);
  const source = JSON.parse(first.jsonChunk + rest.jsonChunk);
  assert.match(source, /第一段/);
  assert.equal(source, (await reader.call("read_project", page)).data);
  const preview = await call("preview_changes", { projectId, expectedRevision: atRevision,
    requestId: "verify_chunks", action: "import.markdown", args: { source } });
  assert.equal(preview.result.pageIds.length, 1);
  assert.equal(preview.blocked.code, "EXISTING_TARGET");
  await call("apply_changes", { projectId, expectedRevision: atRevision,
    requestId: "verify_chunks", action: "import.markdown", args: { source } }, "EXISTING_TARGET");
  const edit = { projectId, expectedRevision: atRevision, requestId: "append", action: "import.markdown",
    args: { source: "第二段", targetPageId: "intro" } };
  await call("preview_changes", edit);
  const updated = await call("apply_changes", edit);
  assert.equal((await reader.call("read_project", next, "STALE_REVISION")).revision, updated.revision);
  const download = { ...save, scope: "project", file: "updated.md" };
  assert.equal((await reader.call("save_file", download, "STALE_REVISION")).revision, updated.revision);
  await reader.call("save_file", { ...download, atRevision: updated.revision });
  assert.match(await readFile(path.join(files, download.file), "utf8"), /第二段/);
  await reader.call("save_file", { ...download, atRevision: updated.revision }, "EEXIST");
});

test("live service: revisions, native changes, binary media, recovery and revocation", { skip: !root }, async t => {
  const { files, env, url } = await fixture(t);
  const { call } = await connect(t, { ...env, LUOJIAN_NEW_PASSWORD: "fixture-editor", LUOJIAN_NEW_READER_PASSWORD: "fixture-reader" });
  const catalog = await call("catalog");
  const remote = await (await fetch(url + "/api/v1/catalog")).json();
  assert.deepEqual(catalog.actions, remote.actions.map(a => a.name));
  assert.deepEqual(catalog.operations, remote.operations.map(o => o.kind));
  assert.ok((await call("catalog", { name: "page.create" })).parameters);
  assert.ok((await call("catalog", { name: "resource:board-edit" })).parameters);
  const created = await call("create_project", {
    name: "临时工程", accessMode: "protected", setEditorPassword: true, readerPasswordMode: "set"
  });
  assert.equal(created.role, "editor");
  assert.equal(created.token, undefined);
  const projectId = created.projectId;
  const project = { projectId };
  const reader = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: "fixture-reader", LUOJIAN_ROLE: "reader" });
  assert.equal((await reader.call("join_project", project)).role, "reader");
  const peer = await connect(t, { ...env, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: "fixture-editor" });
  assert.equal((await peer.call("join_project", project)).role, "editor");
  const edit = { projectId, action: "page.create", args: { id: "intro", title: "项目说明", summary: "保留摘要" }, expectedRevision: 0, requestId: "make-page" };
  await reader.call("apply_changes", edit, "READ_ONLY");
  await reader.call("upload_asset", { projectId, file: "absent.gif", requestId: "denied" }, "READ_ONLY");
  const preview = await call("preview_changes", { ...edit, inspect: "/project/pages/0/title" });
  assert.equal(preview.preview.data, "项目说明");
  assert.equal(preview.applied, false);
  assert.equal((await reader.call("read_project", project)).revision, 0);
  assert.equal((await call("apply_changes", edit)).revision, 1);
  assert.equal((await call("apply_changes", edit)).deduplicated, true);
  await call("apply_changes", { ...edit, args: { title: "changed" } }, "IDEMPOTENCY_CONFLICT");
  assert.equal((await peer.call("apply_changes", edit, "STALE_REVISION")).revision, 1);
  const page = (await peer.call("read_project", { projectId, view: "page", id: "intro" })).page;
  assert.equal(page.summary, "保留摘要");
  assert.equal(page.updatedBy, "MCP test");
  const resource = { id: "board", name: "参考", type: "visualBoard", board: { version: 1, elements: [] } };
  const timestamp = new Date().toISOString();
  const ops = [{ kind: "resource:add", resource }, {
    kind: "page:add", page: { id: "ref_page", title: "参考", kind: "board", resourceId: "board",
      createdAt: timestamp, updatedAt: timestamp }
  }];
  await writeFile(path.join(files, "ops.json"), JSON.stringify({ ops }));
  assert.equal((await call("apply_changes", { projectId, requestId: "board", expectedRevision: 1, file: "ops.json" })).revision, 2);
  const boardPage = await call("read_project", { projectId, view: "page", id: "ref_page" });
  assert.equal(boardPage.page.kind, "board");
  assert.equal(boardPage.page.resourceId, "board");
  await writeFile(path.join(files, "a.gif"), gif);
  const { asset } = await call("upload_asset", { projectId, file: "a.gif", requestId: "asset" });
  const element = { id: "ref", kind: "media", x: 0, y: 0, w: 200, h: 100, name: "a.gif", assetId: asset.id, mime: "image/gif", tags:["参考图"] };
  const delta = { kind: "resource:board-edit", expectedRevision: 2, resourceId: "board", remove: [], upsert: [element] };
  assert.equal((await call("apply_changes", { projectId, requestId: "delta", expectedRevision: 2, ops: [delta] })).revision, 3);
  const read = { projectId, view: "resource", id: "board", pointer: "/resource/board/elements" };
  assert.deepEqual((await call("read_project", read)).data, [element]);
  const boardQuery = { projectId, service: "boards/query", body: { pageId: "ref_page", tags: ["参考图"], expectedRevision: 3 } };
  assert.deepEqual((await call("evaluate", boardQuery)).elements, [element]);
  await call("evaluate", { ...boardQuery, body: { resourceId: "board", expectedRevision: 2 } }, "STALE_REVISION");
  assert.equal((await call("read_project", { ...read, length: 20 })).nextOffset, 20);
  await call("read_project", { ...read, atRevision: 2 }, "STALE_REVISION");
  const updated = Buffer.from(gif);
  updated[13] = 140;
  await writeFile(path.join(files, "b.gif"), updated);
  const replace = { projectId, assetId: asset.id, expectedRevision: 3, file: "b.gif", requestId: "replace" };
  assert.equal((await call("replace_asset", replace)).revision, 4);
  const download = { projectId, kind: "asset", assetId: asset.id, file: "copy.gif" };
  await call("save_file", download);
  assert.deepEqual(await readFile(path.join(files, download.file)), updated);
  await call("save_file", download, "EEXIST");
  assert.equal((await call("cleanup_assets", { projectId, ids: [asset.id] })).removed.length, 0);
  await call("save_file", { projectId, file: "backup.zip", kind: "backup" });
  const { importId } = await call("prepare_import", { file: "backup.zip" });
  assert.equal((await call("import_status", { importId })).state, "ready");
  const restored = await call("commit_import", { importId, name: "恢复副本", accessMode: "open" });
  assert.notEqual(restored.projectId, projectId);
  assert.equal((await call("read_project", { ...read, projectId: restored.projectId })).data.length, 1);
  assert.equal((await call("delete_project", {
    projectId: restored.projectId, confirmName: restored.name, requestId: "trash", expectedRevision: restored.revision
  })).deleted, true);
  const changed = await call("set_access", { projectId, expectedRevision: 4, accessMode: "public-read" });
  assert.equal(changed.revision, 5);
  assert.equal((await call("read_project", project)).revision, 5);
  await peer.call("apply_changes", { ...edit, expectedRevision: 5, requestId: "revoked" }, "AUTH_REQUIRED");
  await peer.call("read_project", project, "JOIN_REQUIRED");
  await reader.call("read_project", project, "AUTH_REQUIRED");
  assert.equal((await call("read_project", project)).revision, 5);
});

test("live service: form publication, bound ticket, attachment submission and unpublish", { skip: !root }, async t => {
  const { files, env } = await fixture(t);
  const { call } = await connect(t, env);
  const { createResource } = await source("public/core/resources.js");
  const { applySmartDocumentOperations } = await source("public/core/smart-document.js");
  const resource = createResource("smartTable", { id: "orders", name: "Requests" });
  const tableId = resource.smartTable.tables[0].id, viewId = "form_1";
  resource.smartTable = applySmartDocumentOperations(resource.smartTable, [
    { type: "field:add", tableId, field: { id: "photo", title: "Photo", type: "attachment" } },
    { type: "view:add", tableId, view: { id: viewId, title: "Request", type: "form" } }
  ]);
  const { projectId } = await call("create_project", { name: "Forms", accessMode: "open", resources: [resource] });
  const target = { projectId, resourceId: resource.id, tableId, viewId };
  const info = await call("form_status", target);
  assert.equal(info.active, false);
  const active = await call("publish_form", {
    ...target, action: "publish", settings: { audience: "project" },
    expectedShareId: null, expectedSettingsRevision: null
  });
  const form = { ...target, shareId: active.shareId };
  const data = await call("read_form", form);
  await writeFile(path.join(files, "sample.gif"), gif);
  const result = await call("submit_form", {
    ...form, schemaRevision: data.schemaRevision, requestId: "submission", values: { field_1: "Sample" },
    files: [{ questionId: "photo", mime: "image/gif", file: "sample.gif" }]
  });
  assert.equal(result.submitted, true);
  assert.equal((await call("form_status", target)).responses, 1);
  assert.equal((await call("publish_form", {
    ...target, action: "disable", expectedShareId: active.shareId, expectedSettingsRevision: active.settingsRevision
  })).active, false);
});

test("live service: verified WPS membership, role changes and contact editing using a local fake identity provider", { skip: !root }, async t => {
  const { fixtureGrants } = await source("tests/helpers/wps-access-fixture.js");
  const grants = fixtureGrants();
  const { login, env, app } = await fixture(t, false, undefined, grants.options);
  const { createResource } = await source("public/core/resources.js");
  const { smartAutomationContactId } = await source("public/core/smart-document-contact-actor.js");
  const owner = await connect(t, { ...env, LUOJIAN_WPS_IDENTITY: await login("owner") });
  const member = await connect(t, { ...env, LUOJIAN_WPS_IDENTITY: await login("member") });
  const person = { companyId: "local", userId: "member" };
  const table = createResource("smartTable", { id: "contacts", name: "Contacts" });
  grants.seed({ name: "WPS", accessMode: "wps", wpsMembers: [{ ...person, role: "reader" }] });
  const created = await owner.call("create_project", {
    name: "WPS", accessMode: "wps", resources: [table]
  });
  assert.equal(created.access.canManageAccess, true);
  const target = { projectId: created.projectId };
  assert.equal((await member.call("join_project", target)).role, "reader");
  const change = { ...target, expectedRevision: 0, accessMode: "wps" };
  await member.call("set_access", change, "READ_ONLY");
  const editors = [{ ...person, role: "editor" }];
  const legacy = await owner.raw("set_access", { ...change, wpsMembers: editors });
  assert.equal(legacy.isError, true);
  assert.match(legacy.content[0].text, /wpsMembers/);
  assert.equal((await grants.update(app, target.projectId, editors)).status, 200);
  await member.call("read_project", target, "AUTH_REQUIRED");
  const joined = await member.call("join_project", target);
  assert.equal(joined.role, "editor");
  assert.equal(joined.nickname, "Fixture member");
  assert.equal(joined.access.canManageAccess, false);
  const denied = await member.raw("set_access", { ...change, expectedRevision: 1 });
  assert.equal(denied.isError, true);
  assert.equal(JSON.parse(denied.content[0].text).status, 403);
  await owner.call("join_project", target);
  const { resource } = await owner.call("read_project", { ...target, view: "resource", id: "contacts" });
  const smartTable = structuredClone(resource.smartTable);
  smartTable.tables[0].title = "Edited";
  const operation = { kind: "resource:update", resourceId: "contacts",
    patch: { smartTable }, expected: { smartTable: resource.smartTable } };
  const result = await owner.call("edit_with_reminders", {
    ...target, expectedRevision: 1, requestId: "local-contact", ops: [operation],
    contactReminders: [{ sourceId: "resource:contacts", tableId: smartTable.tables[0].id,
      recordId: "not_assigned", fieldId: "not_contact", recipientIds: [smartAutomationContactId({ ...person, appId: "fixture" })] }]
  });
  assert.equal(result.revision, 2);
  assert.equal(result.contactReminder, undefined);
  assert.equal((await grants.update(app, target.projectId, [])).status, 200);
  await member.call("read_project", target, "AUTH_REQUIRED");
  await member.call("join_project", target, "WPS_NOT_MEMBER");
});

test("manual browser approval persists across MCP processes until explicit logout", { skip: !root }, async t => {
  const { url, caFile, env } = await fixture(t, true);
  const ca = await readFile(caFile);
  const profile = { ...env, LUOJIAN_CA_FILE: caFile };
  const post = (route, body, headers = {}) => new Promise((resolve, reject) => {
    const req = request(url + "/api/" + route, {
      method: "POST", ca, headers: { "Content-Type": "application/json", ...headers }
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk)).on("error", reject).on("end", () => {
        try {
          assert.ok([200, 201].includes(res.statusCode), "HTTP " + res.statusCode);
          resolve({ data: JSON.parse(Buffer.concat(chunks).toString()), headers: res.headers });
        } catch (error) { reject(error); }
      });
    });
    req.on("error", reject).end(JSON.stringify(body));
  });
  const nickname = "Browser owner";
  const created = await post("projects", {
    name: "Consent", nickname, password: "fixture-editor", readerPassword: "fixture-reader", discoverable: false
  });
  const target = { projectId: created.data.project.id };
  const first = await connect(t, profile);
  const pending = await first.call("join_project", target, "MCP_LOGIN_PENDING");
  const link = new URL(pending.loginUrl);
  assert.equal(link.origin + link.pathname, url + "/mcp-login.html");
  const decide = body => post("projects/" + target.projectId + "/assets/mcp-login",
    { requestId: link.hash.slice(1), ...body },
    { Origin: url, Cookie: created.headers["set-cookie"][0].split(";")[0] });
  const { data } = await decide({ decision: "check" });
  assert.equal(data.nickname, nickname);
  await decide({ decision: "approve", identityKey: data.identityKey });
  const approved = await first.call("join_project", target);
  assert.equal(approved.nickname, nickname);
  assert.equal(approved.token, undefined);
  assert.equal(approved.grant, undefined);
  await first.client.close();
  const second = await connect(t, profile);
  assert.equal((await second.call("join_project", target)).nickname, nickname);
  assert.equal((await second.call("logout_project", target)).grantRemoved, true);
  await second.call("join_project", target, "MCP_LOGIN_PENDING");
});

test("AI rules drive stable placement, in-place edits, duplicate prevention and asset reuse", {skip:!root}, async t => {
  const { env, app, files, url, caFile } = await fixture(t, true);
  const { saveRulesFromWorkspace } = await source("tests/helpers/ai-rules-fixture.js");
  const ca = await readFile(caFile);
  const password = "fixture-editor";
  const owner = await new Promise((resolve, reject) => {
    const req = request(url + "/api/projects", { method: "POST", ca, headers: { "content-type": "application/json" } }, res => {
      let json = "";
      res.on("data", chunk => json += chunk).on("end", () => resolve(JSON.parse(json)));
    });
    req.on("error", reject).end(JSON.stringify({ name: "规则", nickname: "测试", password, pages: [] }));
  });
  await saveRulesFromWorkspace(app, owner);
  const projectId = owner.project.id;
  const { call } = await connect(t, { ...env, LUOJIAN_CA_FILE: caFile, LUOJIAN_PROJECT_ID: projectId, LUOJIAN_PASSWORD: password });
  const joined = await call("join_project", { projectId });
  const { editingGuide } = await call("read_project", { projectId, view:"rules", atRevision:joined.revision });
  assert.deepEqual(joined.editingGuide.aiRules, editingGuide.aiRules);
  assert.equal(editingGuide.previewRequired, true);
  assert.ok(editingGuide.aiRules.instructions);
  const input = { projectId, title: "地图", markdown: "第一次" };
  const plan = await call("plan_page", input);
  assert.deepEqual(plan.path, ["设计", "文档-地图"]);
  const change = ({ action, args, expectedRevision }, requestId) => ({ projectId, action, args, expectedRevision, requestId });
  assert.deepEqual(plan.editingGuide.aiRules, editingGuide.aiRules);
  await call("apply_changes", change(plan, "create_plan"), "AI_PREVIEW_REQUIRED");
  const preview = await call("preview_changes", change(plan, "create_plan"));
  assert.equal(preview.editingGuide.review.items.at(-1).path,"设计 / 文档-地图");
  await call("apply_changes", change(plan, "create_plan"));
  assert.equal((await call("plan_page", input)).outcome, "unchanged");
  const update = await call("plan_page", { ...input, markdown: "第二次" });
  assert.equal(update.pageId, plan.pageId);
  assert.equal(update.args.steps[0].action, "block.update");
  await call("apply_changes", change(update, "update_plan"), "AI_PREVIEW_REQUIRED");
  await call("preview_changes", change(update, "update_plan"));
  const { revision } = await call("apply_changes", change(update, "update_plan"));
  assert.equal((await call("apply_changes", change(update, "update_plan"))).deduplicated,true);
  const detail = await call("read_project", { projectId, view: "page", id: plan.pageId });
  assert.equal(detail.page.blocks[0].content, "第二次");
  const duplicate = { projectId, expectedRevision: revision, requestId: "copy", action: "page.create",
    args: { title: "文档-地图", parentId: detail.page.parentId } };
  for (const tool of ["preview_changes", "apply_changes"]) {
    const result = await call(tool, duplicate, "EXISTING_TARGET");
    assert.equal(result.candidates[0].id, plan.pageId);
  }
  await call("apply_changes", { ...duplicate, args: { title: "散落页面" } }, "AI_RULE_VIOLATION");
  assert.equal((await call("read_project", { projectId })).revision, revision);
  const file = "demo.gif";
  await writeFile(path.join(files, file), gif);
  const first = await call("upload_asset", { projectId, file, requestId: "first" });
  const second = await call("upload_asset", { projectId, file, requestId: "retry" });
  assert.equal(second.asset.id, first.asset.id);
  assert.equal(second.deduplicated, true);
  const changed = Buffer.from(gif);
  changed[13] = 140;
  await writeFile(path.join(files, file), changed);
  await call("upload_asset", { projectId, file, requestId: "changed" }, "EXISTING_ASSET");
  assert.equal((await call("read_project", { projectId, view: "assets" })).assets.length, 1);
  const at = await saveRulesFromWorkspace(app, owner, { version:1, instructions:"先列出依据。" });
  await writeFile(path.join(files,"proof.gif"), changed);
  const linked={projectId,expectedRevision:at,requestId:"binary_proof",action:"page.create",args:{
    id:"proof",title:"依据",blocks:[{type:"markdown",id:"text",content:"![图片](proof.gif)"}]
  }};
  const withFile=await call("preview_changes",linked);
  assert.equal(withFile.localReferences[0].outcome,"asset");
  assert.equal((await call("apply_changes",linked)).revision,at+1);
  assert.equal((await call("read_project",{projectId,view:"assets"})).assets.length,2);
});

test("typed pages reuse the original shared table and the same page across edits", {skip:!root}, async t => {
  const { env, files } = await fixture(t);
  const { call } = await connect(t, env);
  const { projectId, revision } = await call("create_project", { name: "表格页", accessMode: "open" });
  await call("apply_changes", { projectId, expectedRevision: revision, action: "resource.create", requestId: "original",
    args: { id: "original", name: "开发跟踪", type: "smartTable" } });
  const input = { projectId, title: "开发跟踪", kind: "smartTable" };
  const plan = await call("plan_page", input);
  assert.equal(plan.resourceId, "original");
  assert.deepEqual(plan.path, ["表格", "开发跟踪"]);
  assert.deepEqual(plan.args.steps.map(s => s.action), ["page.create", "page.create"]);
  const { revision: next } = await call("apply_changes", { projectId, expectedRevision: plan.expectedRevision,
    requestId: "embed", action: plan.action, args: plan.args });
  assert.equal((await call("plan_page", input)).outcome, "unchanged");
  const board = await call("plan_page", { projectId, title: "原画", directory: ["设计", "评审"], kind: "board" });
  assert.deepEqual(board.path, ["设计", "评审", "原画"]);
  await call("apply_changes", { projectId, expectedRevision: next, requestId: "board", action: board.action, args: board.args });
  const result = await call("read_project", { projectId });
  assert.equal(result.resources, 2);
  await writeFile(path.join(files, "ops.json"), JSON.stringify({ ops: [
    { kind: "resource:add", resource: { id: "duplicate", name: "原画", type: "visualBoard", board: { version: 1, elements: [] } } }
  ] }));
  await call("apply_changes", { projectId, expectedRevision: result.revision, requestId: "another", file: "ops.json" }, "EXISTING_TARGET");
  assert.equal((await call("read_project", { projectId })).resources, 2);
});

test("one stdio server keeps independent CA pools for simultaneous Codex connections", { skip: !root }, async t => {
  const first = await fixture(t, true);
  const second = await fixture(t, true);
  const home = first.env.HOME;
  const profiles = path.join(home, ".config", "luojian-mcp", "profiles");
  await mkdir(profiles, { recursive: true, mode: 0o700 });
  const key = "session-" + createHash("sha256").update(JSON.stringify("other")).digest("hex");
  await writeFile(path.join(profiles, "overrides.json"), JSON.stringify({
    [key]: { target: { url: second.url } }
  }), { mode: 0o600 });
  const { client } = await connect(t, { ...first.env, LUOJIAN_CA_FILE: first.caFile });
  async function workspace(sessionId) {
    const response = await client.callTool({
      name: "workspace", arguments: { pointer: "/workspaceId" }, _meta: { sessionId }
    });
    assert.ok(!response.isError, response.content[0].text);
    return JSON.parse(response.content[0].text).data;
  }
  const [a, b] = await Promise.all([workspace("initial"), workspace("other")]);
  assert.ok(a && b);
  assert.notEqual(a, b);
  assert.deepEqual(await Promise.all([workspace("other"), workspace("initial")]), [b, a]);
});

test("local document references become linked child pages or project assets after a matched preview", {skip:!root}, async t=>{
  const {env,files} = await fixture(t);
  const folder=path.join(files,"Plugins","GameMaterials");
  await mkdir(folder,{recursive:true});
  await writeFile(path.join(folder,"说明.md"),"# 说明\n\n实际说明正文");
  await writeFile(path.join(folder,"数据.json"),'{"A":12345678901234567890}');
  await writeFile(path.join(folder,"颜色.gif"),gif);
  const {call} = await connect(t,{...env,LUOJIAN_CONTEXT_ROOT:files});
  const {projectId,revision}=await call("create_project",{name:"本地说明",accessMode:"open"});
  const change={projectId,expectedRevision:revision,requestId:"ref1",action:"page.create",args:{id:"spec",title:"选型",
    blocks:[{id:"body",type:"markdown",content:"依据 `Plugins/GameMaterials/说明.md`\n\n[查看数据](Plugins/GameMaterials/数据.json)\n\n![颜色](Plugins/GameMaterials/颜色.gif)\n\n`Plugins/GameMaterials/*.uasset`"}]}};
  const preview=await call("preview_changes",change);
  assert.deepEqual(preview.localReferences.map(r=>r.outcome),["page","page","asset"]);
  assert.equal((await call("read_project",{projectId,view:"assets"})).assets.length,0);
  await writeFile(path.join(folder,"说明.md"),"第二次修改");
  await call("apply_changes",change,"REFERENCE_PREVIEW_REQUIRED");
  const confirmed=await call("preview_changes",change);
  const receipt=await call("apply_changes",change);
  assert.equal(receipt.revision,revision+1);
  const read=async id=>(await call("read_project",{projectId,view:"page",id})).page;
  const body=(await read("spec")).blocks[0].content;
  for(const ref of confirmed.localReferences) {
    const child=await read(ref.pageId);
    assert.equal(child.parentId,"spec");
    assert.ok(body.includes("[["+ref.pageId+"|"));
    if(ref.source.endsWith(".md"))assert.equal(child.blocks[0].content,"第二次修改");
    if(ref.source.endsWith(".json"))assert.ok(child.blocks[0].content.includes("12345678901234567890"));
    if(ref.source.endsWith(".gif"))assert.equal(child.blocks[0].type,"image");
  }
  assert.ok(body.includes("*.uasset")&&!body.includes("GameMaterials/说明.md"));
  assert.equal((await call("apply_changes",change)).revision,receipt.revision);
  assert.equal((await call("read_project",{projectId,view:"assets"})).assets.length,1);
  await writeFile(path.join(folder,"变更.csv"),"编号,金额\n001,120");
  const op = { projectId, expectedRevision:receipt.revision, requestId:"ref-ops", ops:[
    {kind:"block:update",pageId:"spec",id:"body",expected:{content:body},patch:{content:body+"\nPlugins/GameMaterials/变更.csv"}}
  ] };
  const planned=await call("preview_changes",op);
  assert.equal(planned.localReferences[0].outcome,"page");
  assert.equal((await call("apply_changes",op)).revision,receipt.revision+1);
  const sourceId=planned.localReferences[0].pageId;
  assert.ok((await read("spec")).blocks[0].content.includes("[["+sourceId+"|变更.csv]]"));
  assert.ok((await read(sourceId)).blocks[0].content.includes("001,120"));
});
