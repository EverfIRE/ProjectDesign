import { resolveProfile, saveProfile } from "../../luojian-mcp/src/profiles.mjs";
import { developmentProfile } from "../src/development/profile.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, expect, it, vi } from "vitest";
import { snapshot as demo, projectTable } from "./development-fixture.js";
import { developmentHook } from "../src/development/hooks.js";
import { developmentStore } from "../src/development/state.js";
import { createDevelopment, inputs } from "../src/development/service.js";
import { installedEntry, withLuojian } from "../src/development/transport.js";
import type { Step, Progress } from "../src/development/types.js";
import { progressPlan, readContext, setupPlan } from "../src/development/plan.js";

const [major, minor] = process.versions.node.split(".").map(Number);
// Keeper itself supports Node 20. The released Luojian stdio plugin requires 22.13+.
const mcpTest = it.skipIf(major < 22 || (major === 22 && minor < 13));
const projectId = "Pabc";
const actor = { nickname: "测试编辑", authProvider: "local" };
const steps: Step[] = [{ action: "page.create", args: { id: "notes", title: "进度" } }];
const plugin = resolve("../../plugins/luojian-mcp/dist/server.cjs");
let home: string;

beforeEach(async (context) => {
  home = await mkdtemp(join(tmpdir(), "keeper-transport-"));
  // Run last, after the MCP child has released its working directory on Windows.
  context.onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });
  for (const key of ["HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP"]) vi.stubEnv(key, home);
  vi.stubEnv("KEEPER_LUOJIAN_MCP", plugin);
  vi.stubEnv("LUOJIAN_CONFIG", join(home, "config.json"));
});

async function fixture(failure = "") {
  const requests: string[] = [],
    edits: any[] = [];
  let reads = 0;
  const project = {
    id: projectId,
    name: "临时工程",
    revision: 7,
    resources: [],
    pages: [{ id: "large", title: "内容", blocks: [{ content: "长文".repeat(45000) }] }]
  };
  const server = createServer(async (req, res) => {
    const path = req.url!;
    requests.push(path);
    res.setHeader("content-type", "application/json");
    const send = (value: unknown) => res.end(JSON.stringify(value));
    if (path === "/api/v1/workspace") return send({ workspaceId: "ws_fixture", projects: [] });
    if (path.endsWith("/join")) {
      if (failure === "auth") {
        res.statusCode = 401;
        return send({ code: "AUTH_REQUIRED", message: "sensitive-account-123" });
      }
      return send({
        project,
        role: failure === "reader" ? "reader" : "editor",
        nickname: actor.nickname,
        token: "X".repeat(43),
        access: { mode: failure === "inconsistent" ? "wps" : "open" },
        clientId: "test"
      });
    }
    if (path === "/api/v1/catalog")
      return send({
        actions: ["project.batch", "page.create", "page.remove", "smartTable.create", "block.add", "block.update", "smartTable.edit"].map((name) => ({ name })),
        operations: []
      });
    if (path === "/api/v1/projects/" + projectId) {
      reads++;
      return send({ projectId, revision: failure === "changed" && reads > 1 ? 8 : 7, project });
    }
    if (path.endsWith("/actions")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body);
      edits.push(parsed);
      if (failure === "conflict" && !parsed.dryRun) {
        res.statusCode = 409;
        return send({ code: "STALE_REVISION", message: "sensitive-account-123" });
      }
      return send({
        projectId,
        requestId: parsed.requestId,
        project,
        dryRun: parsed.dryRun,
        revision: parsed.dryRun ? 7 : failure === "receipt" ? 10 : 8,
        applied: !parsed.dryRun
      });
    }
    res.statusCode = 404;
    send({});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error();
  const origin = "http://127.0.0.1:" + address.port;
  await writeFile(join(home, "config.json"), JSON.stringify({ url: origin, nickname: actor.nickname }));
  return {
    expected: { origin, workspaceId: "ws_fixture", actor },
    requests,
    edits,
    project,
    close: () => {
      server.close();
    }
  };
}

mcpTest(
  "uses installed stdio, joins by ID, reassembles one revision and commits exactly the previewed batch",
  async (context) => {
    const f = await fixture();
    context.onTestFinished(f.close);
    vi.stubEnv("KEEPER_LUOJIAN_MCP", undefined);
    await withLuojian(projectId, undefined, async ({ snapshot, commit }) => {
      expect(snapshot).toEqual({ ...f.expected, project: f.project });
      await expect(commit(steps, "first")).rejects.toThrow("绑定");
    });
    expect(f.requests.filter((url) => url.endsWith(projectId))).toHaveLength(3);
    expect(f.edits).toHaveLength(0);
    const revision = await withLuojian(projectId, f.expected, async ({ commit }) => {
      await expect(commit([{ action: "page.remove", args: {} }], "bad")).rejects.toThrow("不支持");
      const result = await commit(steps, "write");
      await expect(commit(steps, "write")).rejects.toThrow("绑定");
      return result;
    });
    expect(revision).toBe(8);
    expect(f.edits).toEqual(
      [true, false].map((dryRun) => ({
        action: "project.batch",
        args: { steps },
        expectedRevision: 7,
        dryRun,
        requestId: "write"
      }))
    );
  }
);
mcpTest("verifies Easy policy after remote preview and before apply", async (context) => {
  const f = await fixture();
  context.onTestFinished(f.close);
  await expect(
    withLuojian(projectId, f.expected, ({ commit }) =>
      commit(steps, "changed-mode", async () => {
        throw Error("revoked");
      })
    )
  ).rejects.toThrow("revoked");
  expect(f.edits.map((op) => op.dryRun)).toEqual([true]);
});
mcpTest("rejects mismatched bindings at the earliest boundary", async (context) => {
  const f = await fixture();
  context.onTestFinished(f.close);
  const operation = vi.fn();
  await expect(withLuojian(projectId, { ...f.expected, origin: "https://example.org" }, operation)).rejects.toThrow(
    "地址"
  );
  expect(f.requests).toEqual([]);
  await expect(withLuojian(projectId, { ...f.expected, workspaceId: "other" }, operation)).rejects.toThrow("工作空间");
  expect(f.requests).toEqual(["/api/v1/workspace"]);
  await expect(
    withLuojian(projectId, { ...f.expected, actor: { ...actor, userId: "other" } }, operation)
  ).rejects.toThrow("身份");
  expect(operation).not.toHaveBeenCalled();
  expect(f.edits).toHaveLength(0);
});
mcpTest.each([
  ["auth", "授权", 0],
  ["reader", "授权", 0],
  ["inconsistent", "授权", 0],
  ["changed", "修订", 0],
  ["conflict", "修订", 2],
  ["receipt", "回执", 2]
] as const)("fails safely without retries or raw messages for %s", async (failure, message, count) => {
  const f = await fixture(failure);
  try {
    const error = await withLuojian(projectId, f.expected, ({ commit }) => commit(steps, "write")).catch(
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(message);
    expect(String(error)).not.toContain("sensitive-account");
    expect(f.edits).toHaveLength(count);
  } finally {
    f.close();
  }
});
it("finds the pinned AiToolSet sibling in a relocated versioned cache and rejects changed bytes", async () => {
  vi.stubEnv("KEEPER_LUOJIAN_MCP", undefined);
  const market = join(home, "custom cache", "aitoolset");
  const version = async (id: string) =>
    JSON.parse(await readFile(resolve("../../plugins", id, ".codex-plugin/plugin.json"), "utf8")).version;
  const here = join(market, "project-design-keeper", await version("project-design-keeper"), "dist");
  const root = join(market, "luojian-mcp", await version("luojian-mcp"));
  const server = join(root, "dist", "server.cjs");
  await mkdir(here, { recursive: true });
  await mkdir(join(root, "dist"), { recursive: true });
  await mkdir(join(root, ".codex-plugin"), { recursive: true });
  await copyFile(plugin, server);
  await copyFile(resolve("../../plugins/luojian-mcp/.codex-plugin/plugin.json"), join(root, ".codex-plugin/plugin.json"));
  await expect(installedEntry(here)).resolves.toBe(await realpath(server));
  await writeFile(server, "changed");
  await expect(installedEntry(here)).rejects.toThrow("可信");
});

it("does not accept a tool-supplied project path or fall back from an invalid explicit executable", async () => {
  await expect(withLuojian("../app", undefined, vi.fn())).rejects.toThrow("编号");
  vi.stubEnv("KEEPER_LUOJIAN_MCP", "dist/server.cjs");
  await expect(withLuojian(projectId, undefined, vi.fn())).rejects.toThrow("可信");
  vi.stubEnv("KEEPER_LUOJIAN_MCP", join(home, "dist", "server.cjs"));
  await expect(withLuojian(projectId, undefined, vi.fn())).rejects.toThrow("可信");
});

it.each(["20.19.0", "22.12.0"])("declines Node %s before launching the MCP child process", async (version) => {
  const descriptor = Object.getOwnPropertyDescriptor(process.versions, "node")!;
  Object.defineProperty(process.versions, "node", { ...descriptor, value: version });
  try {
    await expect(withLuojian(projectId, undefined, vi.fn())).rejects.toThrow("22.13");
  } finally {
    Object.defineProperty(process.versions, "node", descriptor);
  }
});

// Opt in only with a trusted sibling source checkout. No deployed service,
// personal profile or machine certificate store participates in this test.
const tools = process.env.KEEPER_TEST_LUOJIAN_ROOT;
it.skipIf(!tools || major < 24)(
  "writes and re-reads through the released MCP and isolated real HTTPS server",
  async () => {
    const entry = pathToFileURL(join(tools!, "server", "app.js")).href;
    const { createApp } = await import(/* @vite-ignore */ entry);
    const app = await createApp({
      dataDir: join(home, "data"),
      host: "127.0.0.1",
      port: 0,
      tls: {},
      wpsEnv: {},
      automationTickMs: 0
    });
    try {
      // beforeEach selects the released marketplace MCP paired with this Keeper.
      const url = "https://127.0.0.1:" + app.port;
      const ca = await readFile(app.caPath);
      const password = "fixture-only-password";
      const id = await new Promise<string>((accept, reject) => {
        const req = request(
          url + "/api/projects",
          { method: "POST", ca, agent: false, headers: { "content-type": "application/json" } },
          (res) => {
            let text = "";
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("end", () => accept(JSON.parse(text).project.id));
          }
        );
        req.on("error", reject);
        req.end(JSON.stringify({ name: "测试", password, nickname: actor.nickname, pages: [], resources: [] }));
      });
      await writeFile(
        join(home, "config.json"),
        JSON.stringify({ url, caFile: app.caPath, projectId: id, nickname: actor.nickname, password })
      );
      const initial = await withLuojian(id, undefined, async ({ snapshot }) => snapshot);
      expect(initial.actor).toEqual(actor);
      const revision = await withLuojian(id, initial, ({ commit }) => commit(steps, "offline"));
      expect(revision).toBe(initial.project.revision + 1);
      const after = await withLuojian(id, initial, async ({ snapshot }) => snapshot);
      expect(after.project.pages.find((page) => page.id === "notes")?.title).toBe("进度");
      expect(after.project.revision).toBe(revision);
      const target = {
        projectId: id,
        module: "建模",
        pageId: "feature",
        resourceId: "tracking",
        parentPageId: "notes"
      };
      const event: Progress = {
        id: "evt_one",
        at: "2026-12-17T10:20:00.000Z",
        taskId: "TASK-01",
        task: "模型预览",
        kind: "development",
        summary: "增加光照",
        details: "预览场景添加环境光",
        verification: "本地对照通过",
        evidence: ["commit:abcd1234"],
        next: "核对材质",
        blocker: "",
        current: "模型支持光照",
        artifacts: [{ name: "验证图", version: "v1", reference: "outputs/render.png" }]
      };
      await withLuojian(id, initial, ({ snapshot, commit }) => commit(setupPlan(snapshot, target).steps, "setup"));
      await withLuojian(id, initial, ({ snapshot, commit }) =>
        commit(progressPlan(snapshot, target, event, true).steps, "progress")
      );
      await withLuojian(id, initial, async ({ snapshot }) => {
        expect(snapshot.project.revision).toBe(revision + 2);
        expect(progressPlan(snapshot, target, event, true).duplicate).toBe(true);
        expect(readContext(snapshot, target, event.taskId)).toMatchObject({
          current: event.current,
          tasks: [{ taskId: event.taskId }],
          events: [{ actor: actor.nickname, summary: event.summary }],
          artifacts: [{ name: "验证图" }]
        });
      });
    } finally {
      await app.close();
    }
  },
  30000
);

it.skipIf(!tools || major < 24)(
  "uses server WPS authorship for direct and resumed browser authorization",
  async () => {
    const entry = pathToFileURL(join(tools!, "server", "app.js")).href;
    const { createApp } = await import(/* @vite-ignore */ entry);
    const nickname = "测试组成员";
    const wpsOAuthClient = {
      appId: "fixture",
      redirectUri: "https://127.0.0.1/api/auth/wps/callback",
      authorizationUrl: (state: string) => "https://fixture.invalid/?state=" + state,
      exchangeCode: async (code: string) => ({ accessToken: code, expiresIn: 3600, tokenType: "bearer" }),
      fetchUser: async (id: string) => ({ id, companyId: "fixture", name: nickname })
    };
    const app = await createApp({
      host: "127.0.0.1",
      port: 0,
      tls: {},
      dataDir: join(home, "wps"),
      wpsOAuthClient,
      wpsEnv: {},
      automationTickMs: 0
    });
    try {
      const url = "https://127.0.0.1:" + app.port;
      const ca = await readFile(app.caPath);
      const api = (path: string, cookie = "", body?: object) =>
        new Promise<{ cookies: string[]; location?: string; result: any }>((accept, reject) => {
          const req = request(
            url + "/api/" + path,
            {
              method: body ? "POST" : "GET",
              ca,
              agent: false,
              headers: { "content-type": "application/json", Cookie: cookie, ...(body ? { Origin: url } : {}) }
            },
            (res) => {
              let text = "";
              res.on("data", (chunk) => {
                text += chunk;
              });
              res.on("end", () =>
                accept({
                  cookies: res.headers["set-cookie"] ?? [],
                  location: res.headers.location,
                  result: res.headers["content-type"]?.includes("application/json") ? JSON.parse(text) : null
                })
              );
            }
          );
          req.on("error", reject);
          req.end(JSON.stringify(body));
        });
      const start = await api("auth/wps/start");
      const state = new URL(start.location!).searchParams.get("state");
      const login = await api("auth/wps/callback?code=fixture&state=" + state, start.cookies[0].split(";")[0]);
      const cookie = login.cookies.find((item) => item.startsWith("lw_wps_identity="))!.split(";")[0];
      const id = (await api("projects", cookie, { name: "署名", accessMode: "wps" })).result.project.id;
      const config = join(home, "config.json");
      const profile = { url, caFile: app.caPath, nickname: "不应采用的本机昵称" };
      await writeFile(config, JSON.stringify({ ...profile, wpsIdentity: cookie.split("=")[1] }), { mode: 0o600 });
      const expected = await withLuojian(id, undefined, async ({ snapshot }) => snapshot);
      expect(expected.actor).toEqual({ nickname, authProvider: "wps" });

      // Grant approval happens in a separate, deliberately interactive fixture
      // client. The actual Keeper process must only resume an existing grant.
      await writeFile(config, JSON.stringify(profile));
      const server = plugin;
      vi.stubEnv("KEEPER_LUOJIAN_MCP", server);
      const initial = new Client({ name: "approval-fixture", version: "1.0.0" });
      try {
        await initial.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [server],
            cwd: home,
            env: { LUOJIAN_CONFIG: config, LUOJIAN_MCP_BROWSER: "manual" },
            stderr: "ignore"
          })
        );
        const joinProject = () => initial.callTool({ name: "join_project", arguments: { projectId: id } });
        const pending = await joinProject();
        const content = pending.content as { text: string }[];
        const requestId = new URL(JSON.parse(content[0].text).loginUrl).hash.slice(1);
        const path = "projects/" + id + "/assets/mcp-login";
        const check = await api(path, cookie, { requestId, decision: "check" });
        expect(check.result.nickname).toBe(nickname);
        const approved = await api(path, cookie, {
          requestId,
          decision: "approve",
          identityKey: check.result.identityKey
        });
        expect(approved.result.approved).toBe(true);
        const joined = await joinProject();
        expect(joined.isError).toBeFalsy();
        const readMode = async () => ({ easyMode: true, revision: "fixture" });
        const store = developmentStore(join(home, "tracking"));
        const keeper = createDevelopment(store, withLuojian, undefined, readMode);
        try {
          // Real WPS SDK receipt, no synthetic proof of editing permission.
          const post = {
            hook_event_name: "PostToolUse",
            tool_name: "mcp__luojian__join_project",
            tool_input: { projectId: id },
            tool_response: joined,
            session_id: "fixture",
            turn_id: "turn-1"
          };
          const root = join(home, "first-checkout");
          await mkdir(root);
          await writeFile(join(root,"验收依据.md"),"# 本地验收说明");
          expect(await developmentHook({ ...post, cwd: root, tool_response: pending }, store, readMode)).toEqual({});
          const activation = await developmentHook({ ...post, cwd: root }, store, readMode);
          expect(activation).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse" } });
          const turn = activation.hookSpecificOutput!.additionalContext.match(/turn 为 (\w+)/)![1];
          const record = (kind: "decision" | "acceptance") =>
            keeper.development_record(
              inputs.development_record.parse({
                root,
                turn,
                milestone: kind,
                progress: {
                  task: "测试自动跟踪",
                  taskId: "TC1",
                  kind,
                  summary: kind === "decision" ? "决定采用测试方案" : "测试验收通过",
                  verification: "已验证测试数据",
                  evidence: ["test.case","验收依据.md"]
                }
              })
            );
          await expect(record("decision")).resolves.toMatchObject({ status: "saved" });
          const saved = await record("acceptance");
          expect(saved).toMatchObject({ status: "saved" });
          expect(await record("acceptance")).toEqual(saved);
          expect(await developmentHook({ ...post, cwd: root }, store, readMode)).toEqual({});
          // A second checkout must reuse the server-normalized template.
          const second = join(home, "second-checkout");
          await mkdir(second);
          const secondJoin = await joinProject();
          const next = await developmentHook({ ...post, cwd: second, tool_response: secondJoin }, store, readMode);
          expect(next).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse" } });
          expect(await keeper.development_report({ root: second })).toMatchObject({
            taskCount: 1,
            eventCount: 2,
            tasks: [{ owner: nickname, currentStatus: "已验收" }]
          });
          expect(await keeper.development_context({ root: second })).toMatchObject({
            revision: saved.revision,
            pending: []
          });
        } finally {
          keeper.close();
        }
      } finally {
        await initial.close();
      }
      await withLuojian(id, expected, async ({ snapshot, commit }) => {
        expect(snapshot.actor).toEqual(expected.actor);
        const sources = snapshot.project.pages.filter(p => p.id.startsWith("lj_source_"));
        expect(sources).toHaveLength(1);
        expect(sources[0].blocks[0].content).toBe("# 本地验收说明");
        expect(JSON.stringify(snapshot.project.pages)).toContain("[[" + sources[0].id + "|验收依据.md]]");
        expect(await commit(steps, "wps_edit")).toBe(snapshot.project.revision + 1);
      });
    } finally {
      await app.close();
    }
  },
  30000
);

it.skipIf(!tools || major < 24)(
  "organizes Keeper pages and shared resource under real project policy without cloning across checkouts",
  async () => {
    const entry = (file: string) => pathToFileURL(join(tools!, file)).href;
    const { createApp } = await import(/* @vite-ignore */ entry("server/app.js"));
    const { saveRulesFromWorkspace, projectRules } = await import(/* @vite-ignore */ entry("tests/helpers/ai-rules-fixture.js"));
    const app = await createApp({ dataDir: join(home, "rules"), host: "127.0.0.1", port: 0, tls: {}, automationTickMs: 0 });
    const store = developmentStore(join(home, "bindings"));
    const keeper = createDevelopment(store, withLuojian, undefined, async () => ({ easyMode: true, revision: "test" }));
    try {
      const url = "https://127.0.0.1:" + app.port;
      const ca = await readFile(app.caPath);
      const password = "fixture-only-password";
      const owner = await new Promise<any>((resolve, reject) => {
        const req = request(url + "/api/projects", { method: "POST", ca, headers: { "content-type": "application/json" } }, res => {
          let result = "";
          res.on("data", chunk => result += chunk).on("end", () => resolve(JSON.parse(result)));
        });
        req.on("error", reject).end(JSON.stringify({ name: "测试组织", nickname: actor.nickname, password, pages: [] }));
      });
      const projectId = owner.project.id;
      await saveRulesFromWorkspace(app, owner, {
        ...projectRules, requireSummary: true, uniqueTitles: true, maxDepth: 3,
        placements: [{ kind: "document", path: "设计/迭代", prefix: "文档-" },
          { kind: "resource", path: "设计/迭代", prefix: "资料-" }]
      });
      await writeFile(join(home, "config.json"), JSON.stringify({ url, caFile: app.caPath, projectId, password, nickname: actor.nickname }));
      for (const checkout of ["first", "second"]) {
        const root = join(home, checkout);
        await mkdir(root);
        await expect(keeper.development_bind({ root, module: "评审", projectId })).resolves.toMatchObject({
          status: "bound", revision: 2
        });
      }
      const snapshot = await withLuojian(projectId, undefined, async client => client.snapshot);
      expect(snapshot.project.pages.map(p => p.title)).toEqual(["设计", "迭代", "文档-评审"]);
      expect(snapshot.project.pages[2].parentId).toBe(snapshot.project.pages[1].id);
      expect(snapshot.project.resources.map(r => r.name)).toEqual(["资料-开发跟踪"]);
      expect(snapshot.project.pages[2].summary).toContain("评审");
    } finally {
      keeper.close();
      await app.close();
    }
  },
  30000
);

mcpTest("shared MCP sessions use the hook's project and isolate a second server, join and queue", async context => {
  const first = await fixture();
  const second = await fixture();
  context.onTestFinished(first.close);
  context.onTestFinished(second.close);
  const root = join(home, "work");
  await mkdir(root);
  const settings = async () => ({ easyMode: false, revision: "normal" });
  const one = { root, sessionId: "one" }, two = { root, sessionId: "two" };
  const prompt = (session_id: string) => developmentHook({ hook_event_name: "UserPromptSubmit", cwd: root, session_id });
  await Promise.all([prompt("one"), prompt("two")]);
  const firstProfile = { target: { url: first.expected.origin, projectId } };
  const secondProfile = { target: { url: second.expected.origin, projectId } };
  const beforeRename = async () => {};
  await saveProfile(one, "project", firstProfile, (await resolveProfile(one)).view.revision, beforeRename);
  await saveProfile(two, "session", secondProfile, (await resolveProfile(two)).view.revision, beforeRename);
  const client = new Client({ name: "scoped-fixture", version: "1" });
  context.onTestFinished(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [plugin], cwd: home,
    env: { LUOJIAN_CONFIG: join(home, "config.json"), LUOJIAN_MCP_BROWSER: "manual" }
  }));
  const tool = (sessionId: string, name = "connection") =>
    client.callTool({ name, arguments: name === "connection" ? {} : { projectId }, _meta: { sessionId } });
  const status = async (id: string) => {
    const response = await tool(id);
    expect(response.isError).toBeFalsy();
    return JSON.parse((response.content as { text: string }[])[0].text);
  };
  const [a, b] = await Promise.all([status("one"), status("two")]);
  expect(a).toMatchObject({ url: first.expected.origin, scope: "project", hookEnabled: true });
  expect(b).toMatchObject({ url: second.expected.origin, scope: "session", hookEnabled: true });
  const joined = await tool("one", "join_project");
  expect(joined.isError).toBeFalsy();
  expect((await status("two")).joined).toEqual([]);
  expect((await status("one")).joined).toEqual([projectId]);
  const post = { hook_event_name: "PostToolUse", tool_name: "mcp__luojian__join_project",
    tool_input: { projectId }, tool_response: joined, cwd: root, session_id: "one" };
  expect(await developmentHook({ ...post, session_id: "two" })).toEqual({});
  expect(second.requests).toEqual([]);
  expect(await developmentHook(post)).toMatchObject({ hookSpecificOutput: { hookEventName: "PostToolUse" } });
  expect(first.edits).toHaveLength(2);
  expect(second.edits).toHaveLength(0);
  const selected = await developmentProfile(one, settings);
  expect(await selected.store.find(root)).toBe(root);
  expect(await (await developmentProfile(two, settings)).store.find(root)).toBeUndefined();
  const current = (await resolveProfile(one)).view;
  await saveProfile(one, "session", { hookEnabled: false }, current.revision, beforeRename);
  expect(await prompt("one")).toEqual({});
  await expect(selected.readMode()).rejects.toThrow("配置已变化");
  expect((await status("one")).hookEnabled).toBe(false);
  expect((await status("two")).hookEnabled).toBe(true);
  await saveProfile(two, "session", null, (await resolveProfile(two)).view.revision, beforeRename);
  expect(await status("two")).toMatchObject({ scope: "project", url: first.expected.origin, joined: [] });
});

it.skipIf(!tools || major < 24)("binds, updates and verifies a native project tracker through the shipped MCP and HTTPS service", async () => {
  const load = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(tools!, name)).href);
  const { createApp } = await load("server/app.js");
  const { createResource } = await load("public/core/resources.js");
  const { createPage } = await load("public/core/wiki.js");
  const { normalizeAiRules } = await load("public/core/ai-rules.js");
  const { saveRulesFromWorkspace } = await load("tests/helpers/ai-rules-fixture.js");
  const app = await createApp({ dataDir: join(home, "weekly"), host: "127.0.0.1", port: 0, tls: {}, wpsEnv: {}, automationTickMs: 0 });
  const keeper = createDevelopment(developmentStore(join(home, "local")));
  try {
    const url = "https://127.0.0.1:" + app.port;
    const ca = await readFile(app.caPath);
    const password = "fixture-only-password";
    const sample = demo();
    projectTable(sample);
    const pages = sample.project.pages.map(p => createPage(p.title, p));
    const resources = sample.project.resources.map(r => createResource("smartTable", r));
    const owner = await new Promise<any>((accept, reject) => {
      const req = request(url + "/api/projects", { method: "POST", ca, agent: false, headers: { "content-type": "application/json" } }, res => {
        let text = "";
        res.on("data", chunk => text += chunk);
        res.on("end", () => accept(JSON.parse(text)));
      });
      req.on("error", reject);
      req.end(JSON.stringify({ name: "周次测试", password, nickname: actor.nickname, pages, resources }));
    });
    expect(owner.project, owner.message).toBeDefined();
    await saveRulesFromWorkspace(app, owner, normalizeAiRules(sample.project.aiRules));
    const id = owner.project.id;
    await writeFile(join(home, "config.json"), JSON.stringify({ url, caFile: app.caPath, projectId: id, nickname: actor.nickname, password }));
    const initial = await withLuojian(id, undefined, async ({ snapshot }) => snapshot);
    const root = join(home, "code");
    await mkdir(root);
    const binding = await keeper.onJoin(root, { projectId: id, name: initial.project.name, nickname: actor.nickname,
      authProvider: "local", revision: initial.project.revision });
    expect(binding).toMatchObject({ mode: "project", status: "bound", revision: initial.project.revision, blockers: [] });
    await writeFile(join(root,"性能.json"),'{"keyframe":12345678901234567890}');
    const progress = { task: "开火动作", taskId: "FIRE-1", summary: "实现开火混合", kind: "development",
      evidence: ["commit:1234567","性能.json"], verification: "单测通过，待实机验证", next: "核对后座",
      current: "动画混合已接入", knowledge: { system: "动画", title: "开火混合", rationale: "保持上层动作连续" } };
    const save = (turn: string, patch = {}) => keeper.development_record(inputs.development_record.parse({
      root, turn, progress: { ...progress, ...patch }
    }));
    expect(await save("first")).toMatchObject({ status: "saved", revision: initial.project.revision + 1 });
    expect(await save("second", { summary: "调整开火延迟", knowledge: undefined })).toMatchObject({ status: "saved", revision: initial.project.revision + 2 });
    const after = await withLuojian(id, initial, async ({ snapshot }) => snapshot.project);
    expect(after.resources).toHaveLength(1);
    expect(after.resources[0].smartTable.tables).toHaveLength(1);
    const rows = after.resources[0].smartTable.tables[0].records;
    expect(rows).toHaveLength(1);
    const page = after.pages.find(p => p.title === "方案-开火混合");
    const sources = after.pages.filter(p => p.id.startsWith("lj_source_"));
    expect(sources).toHaveLength(1);
    expect(sources[0].parentId).toBe(page.parentId);
    expect(sources[0].blocks[0].content).toContain("12345678901234567890");
    expect(page.blocks.find((b: any) => b.type === "markdown").content).toContain("[[" + sources[0].id + "|性能.json]]");
    expect(rows[0].values.knowledge).toEqual([page.id]);
    expect(page.blocks).toContainEqual(expect.objectContaining({ type: "pageLink", pageId: "index_page" }));
    expect(page.blocks.find((b: any) => b.type === "markdown").content).toContain(rows[0].id);
    for (const id of ["management", "common", "mix", "anim"]) {
      const p = after.pages.find(p => p.id === id);
      expect(p.summary).toContain("调整开火延迟");
      expect(p.blocks[0].content).toContain("\n\n## 最近变更\n\n");
      expect(p.blocks[0].content).not.toContain("\\n");
    }
    expect(await keeper.development_report({ root })).toMatchObject({ eventCount: 2, taskCount: 1 });
  } finally {
    keeper.close();
    await app.close();
  }
}, 45000);
