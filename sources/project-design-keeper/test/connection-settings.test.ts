import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createSettingsStore } from "../src/settings/store.js";
import { openSettingsPanel, type SettingsPanel } from "../src/settings/panel.js";
import { developmentProfile } from "../src/development/profile.js";
import { developmentHook } from "../src/development/hooks.js";
import { profileDirectory, resolveProfile, sessionFrom } from "../../luojian-mcp/src/profiles.mjs";

let home: string, root: string;
const panels: SettingsPanel[] = [];
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "keeper-profiles-")));
  for (const key of ["HOME", "USERPROFILE"]) vi.stubEnv(key, home);
  vi.stubEnv("LUOJIAN_CONFIG", undefined);
  root = join(home, "work");
  await mkdir(join(root, ".git"), { recursive: true });
  await mkdir(join(root, "src"));
});
afterEach(async () => {
  await Promise.all(panels.splice(0).map(panel => panel.close()));
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const settings = async () => ({ easyMode: false, revision: "normal" });
async function open(context: { root?: string; sessionId?: string }) {
  let token = "";
  const panel = await openSettingsPanel(createSettingsStore({ cacheDirectory: join(home, "settings") }), {
    context, launch: async url => { token = new URL(url).hash.slice(1); }
  });
  panels.push(panel);
  const url = panel.url + "api/luojian";
  const headers = { origin: new URL(panel.url).origin, "content-type": "application/json", "x-keeper-settings-session": token };
  const read = async () => (await fetch(url, { headers })).json();
  const save = async (scope: string, values: unknown, expectedRevision?: string) =>
    fetch(url, { method: "POST", headers, body: JSON.stringify({ scope, values,
      expectedRevision: expectedRevision ?? (await read()).revision }) });
  return { url, headers, save, read };
}

test("default on, separate target and hook inheritance, git boundaries and reset", async () => {
  const sessionId = "thread-a";
  const ctx = { root, sessionId };
  const panel = await open(ctx);
  const original = await panel.read();
  expect(original.effective).toEqual({ url: "https://127.0.0.1:3210", hookEnabled: true, scope: "builtin", hookScope: "builtin" });
  expect((await panel.save("default", { target: { url: "https://\u200bdefault.example.org/" }, hookEnabled: false })).status).toBe(200);
  expect((await panel.save("project", null, original.revision)).status).toBe(409);
  expect((await panel.save("project", { target: { url: "https://project.example.org", projectId: "game" } })).status).toBe(200);
  const project = await developmentProfile(ctx, settings);
  expect((await panel.save("session", { hookEnabled: true })).status).toBe(200);
  await expect(project.readMode()).rejects.toThrow("配置已变化");
  expect((await panel.read()).effective).toMatchObject({ scope: "project", projectId: "game", hookScope: "session", hookEnabled: true });
  const child = join(root, "src");
  const other = { root: child, sessionId: "thread-b" };
  expect((await resolveProfile(other)).view.effective).toMatchObject({ projectId: "game", hookEnabled: false });
  expect((await panel.save("session", { target: { url: "https://session.example.org" } })).status).toBe(200);
  expect((await panel.read()).effective).toEqual({ scope: "session", url: "https://session.example.org", hookEnabled: false, hookScope: "default" });
  const session = await developmentProfile(ctx, settings);
  await session.store.access(root, async state => { state.autoBindDisabled = true; }, true);
  expect(await project.store.find(root)).toBeUndefined();
  expect(await session.store.find(root)).toBe(root);
  expect((await panel.save("session", null)).status).toBe(200);
  expect((await panel.read()).effective.scope).toBe("project");
  await writeFile(join(child, ".git"), "gitdir: separate-worktree");
  expect((await resolveProfile(other)).view.effective).toMatchObject({ scope: "default", url: "https://default.example.org" });
  for (const scope of ["project", "default"]) expect((await panel.save(scope, null)).status).toBe(200);
  expect((await panel.read()).effective).toEqual(original.effective);
  expect((await createSettingsStore({ cacheDirectory: join(home, "settings") }).read()).easyMode).toBe(false);
});

test("a local default overrides an explicit server without replacing the saved connection", async () => {
  const config = join(home, "config.json");
  const saved = JSON.stringify({ url: "https://remote.example.org", projectId: "Remote" });
  await writeFile(config, saved);
  vi.stubEnv("LUOJIAN_CONFIG", config);
  const panel = await open({ root, sessionId: "active" });
  expect((await panel.read()).effective).toMatchObject({ scope: "local", projectId: "Remote" });
  const html = await (await fetch(new URL("/", panel.url))).text();
  expect(html).toContain("使用本机络简");
  expect(html).toContain('placeholder="https://127.0.0.1:3210"');
  expect((await panel.save("default", { target: { url: "https://127.0.0.1:3210" } })).status).toBe(200);
  const active = (await panel.read()).effective;
  expect(active.url).toBe("https://127.0.0.1:3210");
  expect(active.projectId).toBeUndefined();
  expect((await panel.save("default", null)).status).toBe(200);
  expect((await panel.read()).effective.url).toBe("https://remote.example.org");
  expect(await readFile(config, "utf8")).toBe(saved);
});

test("only an authenticated panel can select a known scope, with no path or credentials in the payload", async () => {
  const panel = await open({});
  expect((await fetch(panel.url)).status).toBe(403);
  expect((await fetch(panel.url, { headers: { ...panel.headers, origin: "https://foreign.invalid" } })).status).toBe(403);
  for (const scope of ["project", "session", "unknown"]) expect((await panel.save(scope, { hookEnabled: false })).status).toBe(400);
  for (const url of ["http://external.invalid", "https://u:p@x.org", "https://x.org/path", "https://x.org/?token=x", "file:///tmp", "https://x.org/#key"])
    expect((await panel.save("default", { target: { url } })).status).toBe(400);
  for (const values of [{ password: "secret" }, { root, hookEnabled: true }, { target: { url: "https://x.org", projectId: "../app" } }])
    expect((await panel.save("default", values)).status).toBe(400);
  const config = join(home, "config.json");
  vi.stubEnv("LUOJIAN_CONFIG", config);
  await writeFile(config, JSON.stringify({ url: "https://private.example.org", password: "secret", projectId: "A" }));
  expect(JSON.stringify(await panel.read())).not.toContain("secret");
  const revision = (await panel.read()).revision;
  const saves = await Promise.all([false, true].map(hookEnabled => panel.save("default", { hookEnabled }, revision)));
  expect(saves.map(r => r.status).sort()).toEqual([200, 409]);
});

test("the prompt only maps session to project, without copying chat or accepting repository settings", async () => {
  const sessionId = "private-thread";
  const meta = { "x-codex-turn-metadata": { session_id: sessionId } };
  expect(sessionFrom(meta)).toBe(sessionId);
  await writeFile(join(root, "overrides.json"), "bad");
  const input = { hook_event_name: "UserPromptSubmit", cwd: join(root, "src"), session_id: sessionId, prompt: "no-transcript" };
  expect(await developmentHook(input)).toEqual({});
  const panel = await open({ sessionId });
  expect((await panel.read()).root).toBe(root);
  expect((await panel.save("project", { hookEnabled: false })).status).toBe(200);
  expect((await resolveProfile({ sessionId })).view.effective.hookEnabled).toBe(false);
  const text = await readFile(join(profileDirectory(), "overrides.json"), "utf8");
  for (const sensitive of [root, sessionId, input.prompt]) expect(text).not.toContain(sensitive);
  expect(await developmentHook({ ...input, agent_id: "worker", cwd: home })).toEqual({});
  expect((await resolveProfile({ sessionId })).view.root).toBe(root);
});
