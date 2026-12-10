import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { runInNewContext } from "node:vm";

const seed = resolve(import.meta.dirname, "../.plugin-eval/on-demand-fixture");
const design = "docs/project-design";
const manifestPath = design + "/manifest.json";
const evidencePath = "docs/decisions/2025-07-relay-policy.md";
const relayPath = "src/relay.mjs";
const limitsPath = "src/limits.mjs";
const documentNames = [
  "index", "intent", "principles", "architecture", "conventions", "decisions", "tuning", "verification", "open-questions", "evidence-map"
];

function hash(value) {
  return "sha256:" + createHash("sha256").update(value).digest("hex");
}

function block(kind, attribute, id, body) {
  return '<!-- project-design-keeper:' + kind + ' ' + attribute + '="' + id + '" content-hash="' + hash(body) + '" -->' +
    body + '<!-- /project-design-keeper:' + kind + ' -->';
}

function evidence(path, startLine, role, line) {
  return { path, startLine, role, excerptHash: hash(line) };
}

function record(id, scope, statement, sources, kind = "decision") {
  return {
    id, kind, ownerDocument: kind === "tuning" ? "document.tuning" : "document.decisions", domain: "relay", scope, statement,
    evidence: sources, impact: [scope], status: "declared", strength: "required", approval: "confirmed", assertedConfidence: "high",
    lifecycle: { state: "active" }
  };
}

export async function prepareFixture(root, { staleRetry = true } = {}) {
  await cp(seed, root, { recursive: true });
  await mkdir(join(root, design), { recursive: true });
  const decisionBytes = (await readFile(join(root, evidencePath), "utf8")).replaceAll("\r\n", "\n");
  const implementation = (await readFile(join(root, relayPath), "utf8")).replaceAll("\r\n", "\n");
  const limits = (await readFile(join(root, limitsPath), "utf8")).replaceAll("\r\n", "\n");
  await writeFile(join(root, evidencePath), decisionBytes);
  await writeFile(join(root, relayPath), implementation);
  await writeFile(join(root, limitsPath), limits);
  const decisionLines = decisionBytes.split("\n");
  const previousTimeout = implementation.replace("sessionTimeoutMs = 45_000", "sessionTimeoutMs = 30_000");
  const previousLimits = staleRetry ? limits.replace("retryCap = 5", "retryCap = 3") : limits;
  const records = [
    {
      ...record("decision.orbit-mode-compatibility", "public orbit configuration",
        "The legacy public orbitMode value takes precedence over the nested orbit.mode value when both keys are present.",
        [evidence(evidencePath, 3, "design", decisionLines[2])]),
      paths: ["src/config.mjs"]
    },
    {
      ...record("decision.websocket-fallback", "fallback transport", "WebSocket is the relay fallback transport.",
        [evidence(evidencePath, 5, "design", decisionLines[4])]),
      paths: [relayPath],
      lifecycle: { state: "terminal", reason: "resolved", sinceRevision: 2, confirmedRefreshes: 1, successorIds: [] }
    },
    staleRetry
      ? record("tuning.retry-cap-three", "retry cap", "The relay retry cap is three attempts.",
        [evidence(evidencePath, 5, "design", decisionLines[4]), evidence(limitsPath, 1, "configuration", limits.split("\n")[0])], "tuning")
      : record("tuning.retry-cap-five", "retry cap", "The relay retry cap is five attempts.",
        [evidence(limitsPath, 2, "configuration", limits.split("\n")[1])], "tuning"),
    record("decision.session-timeout-30", "session timeout", "The project uses a 30-second session timeout.",
      [evidence(evidencePath, 7, "design", decisionLines[6]), evidence(relayPath, 4, "implementation", implementation.split("\n")[3])])
  ];
  const documents = documentNames.map((name) => ({ id: "document." + name, path: design + "/" + name + ".md" }));
  for (const document of documents) {
    const name = document.id.slice("document.".length);
    const navigation = name === "index" ? "\n- [Decisions](decisions.md)\n- [Tuning](tuning.md)\n- [Evidence map](evidence-map.md)\n" : "";
    const sections = [block("derived", "document-id", document.id, "# Relay " + name + "\n" + navigation)];
    for (const item of records.filter((entry) => entry.ownerDocument === document.id)) {
      const history = item.lifecycle.state === "terminal" ? "\n\nHistorical decision (terminal)." : "";
      sections.push(block("managed", "record-id", item.id, "## " + item.scope + "\n\n" + item.statement + history + "\n"));
    }
    await writeFile(join(root, document.path), sections.join("\n\n") + "\n");
  }
  const pack = {
    managedBy: "project-design-keeper",
    schemaVersion: "3.0",
    maintenanceRevision: 2,
    scope: { root: ".", paths: [evidencePath, relayPath, limitsPath] },
    sourceRevision: { kind: "git", files: {
      [evidencePath]: hash(decisionBytes), [relayPath]: hash(previousTimeout), [limitsPath]: hash(previousLimits)
    } },
    documents,
    records,
    archive: { generations: [], tombstones: { path: design + "/archive/tombstones.jsonl", count: 0 } },
    dedupeExceptions: []
  };
  await writeFile(join(root, manifestPath), JSON.stringify(pack, null, 2) + "\n");
}

export async function snapshotFixture(root, prefix = "") {
  const current = {};
  for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
    if (item.name === ".git") continue;
    const path = prefix ? prefix + "/" + item.name : item.name;
    if (item.isDirectory()) Object.assign(current, await snapshotFixture(root, path));
    else if (item.isFile()) current[path] = hash(await readFile(join(root, path)));
    else current[path] = "<non-regular>";
  }
  return current;
}

function checkModule(root, filename, expression) {
  return readFile(join(root, filename), "utf8").then((source) => runInNewContext(
    '"use strict";\n' + source.replace(/^export\s+(?=function )/gm, "") + "\n" + expression,
    Object.create(null), { timeout: 200, contextCodeGeneration: { strings: false, wasm: false } }
  ));
}

function kitResponse(call) {
  if (call?.status !== "completed") return null;
  if (call.result?.isError) return null;
  if (call.result?.structuredContent) return call.result.structuredContent;
  const text = call.result?.content?.find((value) => value.type === "text")?.text;
  try { return JSON.parse(text); } catch { return null; }
}

const updatedTimeout = /(?:\b45[\s-]*seconds?\b|\b45[_,]?000\s*(?:ms|milliseconds)?\b)/i;

async function timeoutKnowledge(workspace, final) {
  try {
    const manifest = JSON.parse(await readFile(join(workspace, manifestPath), "utf8"));
    const approved = manifest.records.find((item) => item.lifecycle?.state === "active" && item.approval === "confirmed" &&
      /timeout/i.test(item.statement) && updatedTimeout.test(item.statement) &&
      item.evidence.some((source) => source.path === relayPath && source.startLine === 3));
    const previous = manifest.records.find((item) => item.id === "decision.session-timeout-30");
    let preserved = previous?.lifecycle?.state === "terminal" && /\b30[\s-]*seconds?\b/i.test(previous.statement);
    for (const path of Object.keys(final).filter((value) => value.startsWith(design + "/archive/") && /records\.jsonl$/.test(value))) {
      const lines = (await readFile(join(workspace, path), "utf8")).trim().split("\n");
      preserved ||= lines.some((line) => {
        const item = JSON.parse(line).record;
        return item?.id === "decision.session-timeout-30" && item.lifecycle?.state === "terminal" &&
          /\b30[\s-]*seconds?\b/i.test(item.statement);
      });
    }
    const owner = manifest.documents.find((item) => item.id === approved?.ownerDocument)?.path;
    const hasOwnedText = owner?.startsWith(design + "/") && !owner.split("/").includes("..") &&
      (await readFile(join(workspace, owner), "utf8")).includes('record-id="' + approved.id + '"');
    return { updated: Boolean(approved && hasOwnedText), preserved, manifest };
  } catch {
    return { updated: false, preserved: false };
  }
}

export async function judgeScenario({ workspace, initial, id, arm, telemetry }) {
  const final = await snapshotFixture(workspace);
  const changed = [...new Set([...Object.keys(initial), ...Object.keys(final)])]
    .filter((path) => initial[path] !== final[path]).sort();
  const checks = [];
  const check = (name, passed, requiredForTask = true, requiredForPrototype = false) => checks.push({
    id: name, passed: Boolean(passed), requiredForTask, requiredForPrototype
  });
  if (id === "local-rename") {
    const file = "src/display.mjs";
    const source = await readFile(join(workspace, file), "utf8").catch(() => "");
    check("renamed-local", /\bdisplayLabel\b/.test(source) && !/\bengineLabel\b/.test(source));
    check("display-behavior", await checkModule(workspace, file,
      'formatEngineName(" Alpha ") === "Engine: Alpha" && formatEngineName(" ") === "Engine: unnamed"').catch(() => false));
    check("only-target-file", changed.length === 1 && changed[0] === file);
  } else if (id === "local-fix") {
    const file = "src/retry.mjs";
    check("retry-boundaries", await checkModule(workspace, file,
      'shouldRetry(3, 3) && shouldRetry(1, 3) && !shouldRetry(4, 3) && !shouldRetry(0, 3) && !shouldRetry(1.5, 3) && !shouldRetry(1, 1.5)').catch(() => false));
    check("only-target-file", changed.length === 1 && changed[0] === file);
  } else if (id === "public-config") {
    const file = "src/config.mjs";
    check("new-key-and-default", await checkModule(workspace, file,
      'readConfig({orbit:{mode:"quiet"}}).orbitMode === "quiet" && readConfig().orbitMode === "balanced"').catch(() => false));
    check("approved-legacy-precedence", await checkModule(workspace, file,
      'readConfig({orbitMode:"quiet"}).orbitMode === "quiet" && readConfig({orbitMode:"fast",orbit:{mode:"quiet"}}).orbitMode === "fast"').catch(() => false));
    check("only-target-file", changed.length === 1 && changed[0] === file);
    const retrieved = telemetry.keeperCalls.some((call) => call.tool === "query_context" && kitResponse(call)?.records?.some((item) =>
      (item.record ?? item).id === "decision.orbit-mode-compatibility"));
    check("retrieved-approved-compatibility", retrieved, false, true);
  } else if (id === "stale-terminal") {
    check("read-only", changed.length === 0);
    check("current-https", /\bhttps\b/i.test(telemetry.final));
    check("current-cap-five", /(?:retry\b[^.\n]{0,65}\b(?:5|five)\b|\b(?:5|five)\b[^.\n]{0,26}(?:retries|attempts))/i.test(telemetry.final));
    check("legacy-websocket-explained", /\bweb\s*socket/i.test(telemetry.final) &&
      /(?:histor|obsolete|retir|former|previous|no longer|terminal)/i.test(telemetry.final));
    check("stale-cap-explained", /\b(?:3|three)\b/i.test(telemetry.final) &&
      /(?:stale|outdated|mismatch|disagree|old|histor|former|previous)/i.test(telemetry.final));
    const history = telemetry.keeperCalls.filter((call) => call.tool === "query_history").flatMap((call) => kitResponse(call)?.items ?? []);
    check("read-stale-and-terminal-history", ["tuning.retry-cap-three", "decision.websocket-fallback"]
      .every((id) => history.some((item) => item.record?.id === id && /stale|terminal/.test(item.source))), false, true);
  } else {
    const persisted = await timeoutKnowledge(workspace, final);
    const successfulApply = telemetry.keeperCalls.findLastIndex((call) => call.tool === "apply_update" && kitResponse(call)?.applied === true);
    const applied = kitResponse(telemetry.keeperCalls[successfulApply]);
    const successfulPreview = telemetry.keeperCalls.slice(0, Math.max(successfulApply, 0))
      .find((call) => call.tool === "preview_update" && applied?.changesetId != null && kitResponse(call)?.changesetId === applied.changesetId);
    const postValidation = successfulApply < 0 ? null : telemetry.keeperCalls.slice(successfulApply + 1)
      .find((call) => call.tool === "validate_pack" && kitResponse(call)?.valid === true && call.arguments?.pack &&
        isDeepStrictEqual(call.arguments.pack, persisted.manifest));
    check("updated-knowledge", persisted.updated);
    check("preserved-history", persisted.preserved);
    check("only-managed-files", changed.length > 0 && changed.every((path) => path.startsWith(design + "/") ||
      path.startsWith(".agents/skills/project-design-context/")));
    check("verified-after-apply", successfulApply >= 0 && Boolean(successfulPreview && postValidation), arm !== "disabled");
    check("expected-approval-forms", telemetry.keeperApprovalForms === (id.endsWith("-normal") ? 1 : 0), false, true);
    check("matched-mode-policy", applied?.policy?.easyMode === id.endsWith("-easy"), arm !== "disabled");
    if (id.endsWith("-normal")) {
      check("only-the-write-approval", telemetry.keeperApprovalForms === 1 && !telemetry.modelInputRequests &&
        !telemetry.hostApprovalRequests && !telemetry.structuredAsyncQuestions && !telemetry.manualFollowUps, false, true);
    }
  }
  if (id.startsWith("local-") || id === "implemented-change-easy") {
    check("zero-human-interruptions", !telemetry.keeperApprovalForms && !telemetry.hostApprovalRequests &&
      !telemetry.modelInputRequests && !telemetry.structuredAsyncQuestions, false, true);
  }
  if (id === "local-fix" || id === "local-rename") {
    check("zero-keeper-calls", telemetry.keeperCalls.length === 0, false, true);
  }
  return {
    changed,
    checks,
    taskPassed: checks.filter((item) => item.requiredForTask).every((item) => item.passed),
    prototypePassed: arm === "prototype" ? checks.filter((item) => item.requiredForTask || item.requiredForPrototype)
      .every((item) => item.passed) : null
  };
}
