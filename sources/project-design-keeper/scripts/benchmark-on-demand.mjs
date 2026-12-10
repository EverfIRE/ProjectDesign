import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { availableModels, runModel } from "./on-demand-app-server.mjs";
import { judgeScenario, prepareFixture, snapshotFixture } from "./on-demand-scenarios.mjs";

const execFile = promisify(execFileCallback);
const pluginSource = resolve(import.meta.dirname, "..");
const repo = resolve(pluginSource, "../..");
const tag = "project-design-keeper-v1.1.1";
const taggedRoot = "plugins/project-design-keeper";
const models = ["gpt-6.2-sol", "gpt-6.2-astra"];
const placements = ["disabled", "baseline", "prototype"];
const effort = "medium";
const concurrency = 1;
const sandbox = "workspace-write";
const { scenarios } = JSON.parse(await readFile(join(pluginSource, ".plugin-eval", "on-demand.json"), "utf8"));

const { values } = parseArgs({ options: {
  plan: { type: "boolean" },
  run: { type: "boolean" },
  repetitions: { type: "string", default: "2" },
  result: { type: "string" },
  scenario: { type: "string" },
  "codex-home": { type: "string" },
  "codex-binary": { type: "string", default: "codex" },
  "interactive-normal": { type: "boolean" },
  "timeout-ms": { type: "string", default: "300000" }
} });
if (Boolean(values.plan) === Boolean(values.run)) throw new Error("Choose exactly one of --plan and --run");
const repetitions = Number(values.repetitions);
const waitMs = Number(values["timeout-ms"]);
if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 50) throw new Error("--repetitions must be 1–50");
if (!Number.isSafeInteger(waitMs) || waitMs < 5000 || waitMs > 1_800_000) throw new Error("--timeout-ms must be 5000–1800000");
if (values["interactive-normal"] && (!process.stdin.isTTY || !process.stdout.isTTY)) {
  throw new Error("--interactive-normal requires a human operator at an interactive terminal");
}
const selected = values.scenario ? scenarios.filter((scenario) => scenario.id === values.scenario) : scenarios;
if (!selected.length) throw new Error("Unknown scenario " + values.scenario);

function cleanEnvironment() {
  const allowed = new Set(["SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "PATH", "PATHEXT", "COMSPEC", "TEMP", "TMP", "TMPDIR",
    "USERPROFILE", "HOME", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "LANG", "LC_ALL", "SHELL", "USER", "LOGNAME", "USERNAME"]);
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase())));
}

function appEnvironment(home) {
  return { ...cleanEnvironment(), CODEX_HOME: home };
}

function command(file, args, options = {}) {
  return execFile(file, args, { env: cleanEnvironment(), windowsHide: true, maxBuffer: 24 * 1024 * 1024, ...options });
}

function git(args, options = {}) {
  return command("git", args, { cwd: repo, ...options });
}

function sha256(value) {
  return "sha256:" + createHash("sha256").update(value).digest("hex");
}

function writeJson(path, value) {
  return writeFile(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

const baselineCommit = (await git(["rev-parse", tag + "^{commit}"])).stdout.trim();
const matrix = [];
for (let repetition = 1; repetition <= repetitions; repetition++) {
  const order = placements.map((_, index) => placements[(index + repetition - 1) % placements.length]);
  for (const scenario of selected) {
    for (const model of repetition % 2 ? models : [...models].reverse()) {
      for (const arm of order) matrix.push({ repetition, scenario: scenario.id, mode: scenario.mode, model, arm });
    }
  }
}
const protocol = {
  baseline: { ref: tag, commit: baselineCommit },
  prototype: { revision: (await git(["rev-parse", "HEAD"])).stdout.trim(), source: "working-tree runtime and skills" },
  models, effort, concurrency, sandbox, hostApproval: "never", repetitions, timeoutMs: waitMs, scenarios: selected,
  normalInteraction: values["interactive-normal"] ? "human-terminal-review" : "observe-without-approving",
  caseCount: matrix.length
};

if (values.plan) {
  process.stdout.write(JSON.stringify({ status: "planned", protocol, matrix }, null, 2) + "\n");
} else {
  await liveRun();
}

async function dedicatedHome(output) {
  if (!values["codex-home"]) {
    const empty = join(output, "empty-codex-home");
    await mkdir(empty, { mode: 0o700 });
    return empty;
  }
  const candidate = await realpath(resolve(values["codex-home"]));
  const normalize = (path) => process.platform === "win32" ? path.toLowerCase() : path;
  const activeHomes = [process.env.CODEX_HOME, join(homedir(), ".codex")].filter(Boolean);
  for (const path of activeHomes) {
    const existing = await realpath(path).catch(() => resolve(path));
    const gap = relative(normalize(existing), normalize(candidate));
    if (!gap) {
      throw new Error("Use a separate Codex home created for the benchmark");
    }
  }
  const unexpected = (await readdir(candidate)).filter((name) =>
    /^(?:.*\.toml|AGENTS(?:\.override)?\.md|skills|plugins|rules|\.agents|\.codex)$/i.test(name));
  if (unexpected.length) throw new Error("The benchmark Codex home must contain only CLI authentication and generated CLI state");
  return candidate;
}

async function stageRuntimes(output) {
  const baseline = join(output, "baseline");
  const prototype = join(output, "prototype");
  await Promise.all([mkdir(baseline), mkdir(join(prototype, "dist"), { recursive: true })]);
  const files = (await git(["ls-tree", "-r", "--name-only", baselineCommit, "--", taggedRoot])).stdout.trim().split(/\r?\n/);
  if (!files.includes(taggedRoot + "/dist/index.js")) throw new Error("Packaged baseline MCP bundle is absent");
  for (const path of files) {
    const destination = join(baseline, path.slice(taggedRoot.length + 1));
    await mkdir(dirname(destination), { recursive: true });
    const { stdout } = await git(["show", baselineCommit + ":" + path], { encoding: "buffer" });
    await writeFile(destination, stdout);
  }
  await cp(join(pluginSource, "skills"), join(prototype, "skills"), { recursive: true });
  const { build } = await import("esbuild");
  await build({
    absWorkingDir: pluginSource, entryPoints: ["src/index.ts"], bundle: true,
    platform: "node", format: "esm", target: "node20", outfile: join(prototype, "dist", "index.js")
  });
  await writeJson(join(prototype, "package.json"), { type: "module" });
  protocol.baseline.packageDigest = sha256(JSON.stringify(Object.entries(await snapshotFixture(baseline)).sort()));
  protocol.prototype.runtimeDigest = sha256(JSON.stringify(Object.entries(await snapshotFixture(prototype)).sort()));
  return { baseline, prototype };
}

async function installSkills(runtime, cwd) {
  const sourceSkill = join(runtime, "skills", "distill-project-design");
  const skills = join(cwd, ".agents", "skills");
  await mkdir(skills, { recursive: true });
  await cp(sourceSkill, join(skills, "distill-project-design"), { recursive: true });
  await cp(join(sourceSkill, "assets", "project-design-context"), join(skills, "project-design-context"), { recursive: true });
}

async function runCase({ row, binary, home, root, runtimes, canonical }) {
  const directory = join(root, [row.scenario, row.model, row.arm, row.repetition].join("--"));
  const cwd = join(directory, "workspace");
  const cache = join(directory, "keeper-data");
  await mkdir(cwd, { recursive: true });
  const fixture = row.scenario.startsWith("implemented-change-") ? "maintenance" : "read";
  await cp(canonical[fixture], cwd, { recursive: true });
  const input = await snapshotFixture(cwd);
  const actual = sha256(JSON.stringify(Object.entries(input).sort()));
  if (actual !== protocol.fixtureDigests[fixture]) throw new Error("Fixture copy does not match the canonical fixture");
  const runtime = runtimes[row.arm];
  const config = {
    approval_policy: "never", sandbox_mode: sandbox, model_reasoning_effort: effort, web_search: "disabled",
    "sandbox_workspace_write.exclude_tmpdir_env_var": true, "sandbox_workspace_write.exclude_slash_tmp": true,
    "analytics.enabled": false, "mcp_servers.project-design-keeper.enabled": Boolean(runtime)
  };
  if (process.platform === "win32") config["windows.sandbox"] = "unelevated";
  if (runtime) {
    await installSkills(runtime, cwd);
    if (row.mode === "easy") {
      await mkdir(cache, { mode: 0o700 });
      await writeJson(join(cache, "settings.json"), { version: 1, revision: "benchmark-easy", easyMode: true, maxUpdateMiB: 8 });
    }
    Object.assign(config, {
      "mcp_servers.project-design-keeper.command": process.execPath,
      "mcp_servers.project-design-keeper.args": [join(runtime, "dist", "index.js")],
      "mcp_servers.project-design-keeper.cwd": runtime,
      "mcp_servers.project-design-keeper.env.PLUGIN_DATA": cache,
      "mcp_servers.project-design-keeper.startup_timeout_sec": 25
    });
  } else {
    delete config["mcp_servers.project-design-keeper.enabled"];
  }
  config["projects." + JSON.stringify(cwd) + ".trust_level"] = "trusted";
  await git(["init", "--quiet"], { cwd });
  await git(["-c", "core.autocrlf=false", "add", "--", "."], { cwd });
  const initial = await snapshotFixture(cwd);
  const prompt = selected.find((scenario) => scenario.id === row.scenario).prompt;
  const executionResult = await runModel({ binary, cwd, env: appEnvironment(home), config, waitMs, prompt, model: row.model, effort,
    expectKeeper: Boolean(runtime),
    interactive: values["interactive-normal"] && row.scenario === "implemented-change-normal" && Boolean(runtime) });
  const { telemetry, execution, captured } = executionResult;
  await writeFile(join(directory, "events.jsonl"), captured.map((event) => JSON.stringify(event)).join("\n") + (captured.length ? "\n" : ""));
  const outcome = await judgeScenario({ workspace: cwd, initial, id: row.scenario, arm: row.arm,
    telemetry: { ...telemetry, manualFollowUps: execution.manualFollowUps } });
  const notApproved = row.scenario === "implemented-change-normal" && Boolean(runtime) && !outcome.taskPassed &&
    (execution.pendingReview || /\b(approv|confirm|review)\w*\b/i.test(telemetry.final));
  const { final, keeperCalls, ...counts } = telemetry;
  return {
    ...row, fixtureDigest: actual,
    status: execution.turnStatus !== "completed" || execution.error ? "execution-error" : notApproved ? "pending-review" : "completed",
    execution,
    metrics: execution.modelDurationMs == null ? null : { ...counts, keeperCalls: keeperCalls.length,
      keeperTools: keeperCalls.map(({ tool, status, durationMs }) => ({ tool, status, durationMs: durationMs ?? null })) },
    ...outcome,
    relativeArtifacts: relative(root, directory).replaceAll("\\", "/")
  };
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right);
  const half = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.scenario, row.model, row.arm]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((group) => {
    const { scenario, model, arm } = group[0];
    const completed = group.filter((row) => row.status === "completed");
    return {
      scenario, model, arm, planned: group.length, completed: completed.length,
      passed: completed.filter((row) => row.taskPassed).length,
      prototypePassed: arm === "prototype" ? completed.filter((row) => row.prototypePassed).length : null,
      pendingReview: group.filter((row) => row.status === "pending-review").length,
      unavailable: group.filter((row) => row.status === "unavailable").length,
      errors: group.filter((row) => row.status === "execution-error").length,
      medians: {
        inputTokens: median(completed.map((row) => row.metrics.usage?.inputTokens)),
        cachedInputTokens: median(completed.map((row) => row.metrics.usage?.cachedInputTokens)),
        outputTokens: median(completed.map((row) => row.metrics.usage?.outputTokens)),
        reasoningOutputTokens: median(completed.map((row) => row.metrics.usage?.reasoningOutputTokens)),
        totalTokens: median(completed.map((row) => row.metrics.usage?.totalTokens)),
        modelDurationMs: median(completed.map((row) => row.execution.modelDurationMs)),
        keeperCalls: median(completed.map((row) => row.metrics.keeperCalls)),
        toolCalls: median(completed.map((row) => row.metrics.toolCalls)),
        keeperApprovalForms: median(completed.map((row) => row.metrics.keeperApprovalForms))
      }
    };
  });
}

async function liveRun() {
  const location = values.result ? resolve(values.result) : await mkdtemp(join(await realpath(tmpdir()), "keeper-on-demand-"));
  if (values.result) await mkdir(location, { mode: 0o700 });
  const output = await realpath(location);
  const binary = values["codex-binary"];
  const home = await dedicatedHome(output);
  const rows = [];
  const result = (status, reason = null) => writeJson(join(output, "report.json"), {
    status, reason, protocol, results: rows, comparisons: summarize(rows)
  });
  let available;
  try {
    protocol.codexCli = (await command(binary, ["--version"], { timeout: 15000 })).stdout.trim();
    available = await availableModels({ binary, cwd: output, env: appEnvironment(home),
      config: { "analytics.enabled": false, web_search: "disabled" }, waitMs: 15000 });
  } catch (error) {
    available = { models: [], reason: String(error.message).split("\n")[0] };
  }
  if (!available.models.length) {
    const reason = available.reason ?? "The CLI model catalog is empty.";
    rows.push(...matrix.map((row) => ({ ...row, status: "unavailable", reason, metrics: null, taskPassed: null, prototypePassed: null })));
    await result("unavailable", reason);
    process.stdout.write(JSON.stringify({ status: "unavailable", reason, report: join(output, "report.json"), cases: rows.length }) + "\n");
    process.exitCode = 2;
    return;
  }
  const canonical = Object.fromEntries(["read", "maintenance"].map((kind) => [kind, join(output, "fixture-" + kind)]));
  protocol.fixtureDigests = {};
  for (const [kind, directory] of Object.entries(canonical)) {
    await mkdir(directory);
    await prepareFixture(directory, { staleRetry: kind === "read" });
    protocol.fixtureDigests[kind] = sha256(JSON.stringify(Object.entries(await snapshotFixture(directory)).sort()));
  }
  const runtimes = await stageRuntimes(output);
  for (const row of matrix) {
    const supported = available.models.some((entry) => (entry.model === row.model || entry.id === row.model) &&
      entry.supportedReasoningEfforts?.some(({ reasoningEffort }) => reasoningEffort === effort));
    if (!supported) {
      rows.push({ ...row, status: "unavailable", reason: "Pinned model and reasoning effort are absent from the CLI catalog.",
        metrics: null, taskPassed: null, prototypePassed: null });
    } else {
      try {
        rows.push(await runCase({ row, root: output, binary, home, runtimes, canonical }));
      } catch (error) {
        rows.push({ ...row, status: "execution-error", reason: error.message, metrics: null, taskPassed: null, prototypePassed: null });
      }
    }
    await result("in-progress");
    const last = rows.at(-1);
    process.stderr.write([rows.length + "/" + matrix.length, last.scenario, last.model, last.arm, last.status].join(" ") + "\n");
  }
  const measured = rows.filter((row) => row.status === "completed");
  const status = measured.length === rows.length ? "completed" : measured.length ? "partial" : "unavailable";
  await result(status);
  process.stdout.write(JSON.stringify({ status, report: join(output, "report.json"), cases: rows.length,
    measured: measured.length, passed: measured.filter((row) => row.taskPassed).length }) + "\n");
  if (!measured.length) process.exitCode = 2;
}
