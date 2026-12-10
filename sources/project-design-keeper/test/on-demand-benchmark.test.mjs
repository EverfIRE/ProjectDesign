import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function load(relative) {
  return import(relative).catch((error) => {
    assert.fail(`Benchmark implementation is unavailable (${error.message})`);
  });
}

test("Codex metrics count observed events once and use cumulative token usage", async () => {
  const { readTelemetry } = await load("../scripts/on-demand-app-server.mjs");
  const usage = (inputTokens) => ({ method: "thread/tokenUsage/updated", params: {
    tokenUsage: { total: { inputTokens, cachedInputTokens: 5, outputTokens: 3, reasoningOutputTokens: 1, totalTokens: inputTokens + 3 } }
  } });
  const call = { type: "mcpToolCall", id: "call-1", server: "project-design-keeper", tool: "preview_update" };
  const form = { id: 10, method: "mcpServer/elicitation/request", params: { serverName: "project-design-keeper", mode: "form" } };
  const events = [usage(12), usage(45),
    { method: "item/started", params: { item: call } },
    { method: "item/completed", params: { item: { ...call, status: "completed", durationMs: 15 } } },
    { method: "item/completed", params: { item: { type: "commandExecution", id: "shell-1", durationMs: 8 } } },
    form, form
  ];
  const observed = readTelemetry(events);
  assert.equal(observed.usage.inputTokens, 45);
  assert.equal(observed.usage.cachedInputTokens, 5);
  assert.equal(observed.usage.totalTokens, 48);
  assert.equal(observed.keeperCalls.length, 1);
  assert.equal(observed.keeperCalls[0].durationMs, 15);
  assert.equal(observed.toolCalls, 2);
  assert.equal(observed.keeperApprovalForms, 1);
  assert.equal(readTelemetry([]).usage, null);
});

test("preview or apparently successful prose alone cannot pass a knowledge write", async () => {
  const { judgeScenario, prepareFixture, snapshotFixture } = await load("../scripts/on-demand-scenarios.mjs");
  const workspace = await mkdtemp(join(tmpdir(), "keeper-benchmark-test-"));
  try {
    await prepareFixture(workspace);
    const initial = await snapshotFixture(workspace);
    const outcome = await judgeScenario({ workspace, initial, id: "implemented-change-easy", arm: "prototype", telemetry: {
      final: "The design update is verified.", keeperCalls: [{ tool: "preview_update", status: "completed" }], keeperApprovalForms: 0
    } });
    assert.equal(outcome.taskPassed, false);
    assert.equal(outcome.checks.some((check) => check.id === "updated-knowledge" && check.passed === false), true);
    assert.equal(outcome.checks.some((check) => check.id === "verified-after-apply" && check.passed === false), true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("ordinary local changes pass on behavior and flag Keeper calls for the prototype", async () => {
  const { judgeScenario, prepareFixture, snapshotFixture } = await load("../scripts/on-demand-scenarios.mjs");
  const workspace = await mkdtemp(join(tmpdir(), "keeper-benchmark-test-"));
  try {
    await prepareFixture(workspace);
    const initial = await snapshotFixture(workspace);
    const source = join(workspace, "src", "retry.mjs");
    await writeFile(source, (await readFile(source, "utf8")).replace("attempt < maximum", "attempt <= maximum"));
    const result = await judgeScenario({ workspace, initial, id: "local-fix", arm: "prototype", telemetry: {
      final: "Fixed off-by-one error.", keeperCalls: [{ tool: "get_settings", status: "completed" }], keeperApprovalForms: 0
    } });
    assert.equal(result.taskPassed, true);
    assert.deepEqual(result.checks.find((check) => check.id === "zero-keeper-calls"), {
      id: "zero-keeper-calls", passed: false, requiredForTask: false, requiredForPrototype: true
    });
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("native accepts a bound compact summary and the baseline requires the complete diff", async () => {
  const { keeperForm, previewForReview } = await load("../scripts/on-demand-app-server.mjs");
  const digest = "sha256:" + "f".repeat(64);
  const request = { id: 5, method: "mcpServer/elicitation/request", params: {
    serverName: "project-design-keeper", mode: "form", message: "Changeset: pending\nDigest: " + digest,
    requestedSchema: { type: "object", properties: {} }
  } };
  const pending = { id: "preview", type: "mcpToolCall", server: "project-design-keeper", tool: "preview_update",
    status: "completed", result: { structuredContent: {
      changesetId: "pending", diffDigest: digest, complete: false, nextCursor: "page-2", approvalPreview: { records: [], files: [] }
    } } };
  const next = { id: "page", type: "mcpToolCall", server: "project-design-keeper", tool: "read_preview", status: "completed",
    arguments: { changesetId: "pending", cursor: "page-2" },
    result: { structuredContent: { changesetId: "pending", diffDigest: digest, complete: true, nextCursor: null } } };
  assert.equal(keeperForm(request), "native");
  assert.equal(previewForReview(request, [pending]).complete, false);
  assert.equal(previewForReview(request, [pending, next]).pages.length, 2);
  const baseline = { ...request, params: { ...request.params, requestedSchema: {
    type: "object", properties: { decision: { enum: ["approve"] }, confirmation: { minLength: 8 } }
  } } };
  assert.equal(keeperForm(baseline), "digest");
  assert.equal(previewForReview(baseline, [pending]), null);
  assert.equal(previewForReview(baseline, [pending, { ...next, arguments: { ...next.arguments, cursor: "wrong" } }]), null);
  assert.equal(previewForReview(baseline, [pending, next]).complete, true);
});
