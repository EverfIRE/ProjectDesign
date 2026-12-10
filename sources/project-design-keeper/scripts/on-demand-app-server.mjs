import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createInterface } from "node:readline";
import { createInterface as createPrompt } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";

const keeper = "project-design-keeper";
const elicitation = "mcpServer/elicitation/request";
const userInput = "item/tool/requestUserInput";
const formModes = new Set(["form", "openai/form", "openaiForm"]);
const trackedItems = new Set([
  "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall",
  "webSearch", "imageView", "imageGeneration", "browserUse", "skill"
]);
const usageFields = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningOutputTokens", "totalTokens"];

export function readTelemetry(events) {
  const tools = new Map();
  const requests = new Map();
  const messages = [];
  let latestUsage = null;
  for (const event of events) {
    if (event.method === "thread/tokenUsage/updated" && event.params?.tokenUsage?.total) {
      latestUsage = event.params.tokenUsage.total;
    }
    const item = event.params?.item;
    if (["item/started", "item/completed"].includes(event.method) && item && trackedItems.has(item.type)) {
      tools.set(item.id, item);
    }
    if (event.method === "item/completed" && item?.type === "agentMessage") messages.push(item);
    if (event.id !== undefined && event.method &&
        (event.method === elicitation || event.method === userInput || /request(?:Approval|Permissions)$/.test(event.method))) {
      requests.set(String(event.id), event);
    }
  }
  const requestEvents = [...requests.values()];
  return {
    usage: latestUsage && Object.fromEntries(usageFields.map((key) => [key,
      Number.isFinite(latestUsage[key]) ? latestUsage[key] : null
    ])),
    toolCalls: tools.size,
    keeperCalls: [...tools.values()].filter((item) => item.type === "mcpToolCall" && item.server === keeper),
    keeperApprovalForms: requestEvents.filter((item) => item.method === elicitation &&
      item.params?.serverName === keeper && formModes.has(item.params?.mode)).length,
    hostApprovalRequests: requestEvents.filter((item) => /request(?:Approval|Permissions)$/.test(item.method)).length,
    modelInputRequests: requestEvents.filter((item) => item.method === userInput).length,
    structuredAsyncQuestions: messages.reduce((count, item) => count + (item.questions?.length ?? 0), 0),
    final: (messages.findLast((item) => item.phase === "final_answer") ?? messages.at(-1))?.text ?? ""
  };
}

function textInput(text) {
  return [{ type: "text", text, text_elements: [] }];
}

export async function withAppServer({ binary, cwd, env, config, observe = () => {}, waitMs = 240_000 }, task) {
  const child = spawn(binary, [
    "app-server", "--stdio", "--disable", "remote_plugin", "--enable", "tool_call_mcp_elicitation",
    "--enable", "default_mode_request_user_input",
    ...Object.entries(config).flatMap(([key, value]) => ["-c", key + "=" + JSON.stringify(value)])
  ], { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const events = new EventEmitter();
  const pending = new Map();
  let seq = 0;
  let stopped = false;
  let stderr = "";
  function stop(error) {
    if (stopped) return;
    stopped = true;
    for (const reject of pending.values()) reject(error);
    events.emit("fatal", error);
  }
  child.stderr.setEncoding("utf8").on("data", (value) => { stderr = (stderr + value).slice(-4000); });
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.on("exit", (code) => stop(new Error("Codex app-server exited before completion (" + code + ")")));
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    try {
      const event = JSON.parse(line);
      if (event.method) {
        observe(event);
        events.emit(event.id === undefined ? event.method : "server-request", event);
      } else {
        events.emit("reply:" + event.id, event);
      }
    } catch (error) {
      stop(error);
    }
  });
  const write = (value) => {
    if (stopped) throw new Error("Codex app-server has stopped");
    child.stdin.write(JSON.stringify(value) + "\n");
  };
  function request(method, params) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        pending.delete(id);
        events.removeAllListeners("reply:" + id);
      };
      const fail = (error) => { end(); reject(error); };
      pending.set(id, fail);
      const timer = setTimeout(() => fail(new Error("Codex app-server timed out during " + method)), waitMs);
      events.once("reply:" + id, (event) => {
        if (event.error) return fail(new Error(method + ": " + event.error.message));
        end();
        resolve(event.result);
      });
      try { write({ id, method, params }); } catch (error) { fail(error); }
    });
  }
  const rpc = {
    request, events,
    reply: (id, result) => write({ id, result }),
    reject: (id) => write({ id, error: { code: -32601, message: "This benchmark does not authorize this request." } })
  };
  try {
    await request("initialize", {
      clientInfo: { name: "keeper-on-demand-benchmark", version: "1.0.0" },
      capabilities: { experimentalApi: true }
    });
    write({ method: "initialized" });
    return await task(rpc);
  } catch (error) {
    throw new Error(error.message + (stderr ? "\n" + stderr.trim() : ""), { cause: error });
  } finally {
    lines.close();
    child.stdin.end();
    if (child.exitCode == null && child.signalCode == null && child.pid) {
      const exit = once(child, "exit").catch(() => undefined);
      if (await Promise.race([exit, sleep(1500, "timeout", { ref: false })]) === "timeout") child.kill();
    }
  }
}

export async function availableModels(options) {
  return withAppServer(options, async ({ request }) => {
    const account = await request("account/read", { refreshToken: false });
    if (!account?.account && account?.requiresOpenaiAuth !== false) {
      return { models: [], reason: "The isolated Codex home has no authenticated account." };
    }
    const models = [];
    let cursor = null;
    do {
      const page = await request("model/list", { includeHidden: false, cursor });
      models.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return { models, reason: null };
  });
}

function waitForTurn(rpc, turnId, captured, signal) {
  const finished = (event) => event.method === "turn/completed" && event.params?.turn?.id === turnId;
  const existing = captured.find(finished);
  if (existing) return Promise.resolve(existing.params.turn);
  return new Promise((resolve, reject) => {
    const end = () => {
      rpc.events.off("turn/completed", receive);
      rpc.events.off("fatal", fail);
      signal.removeEventListener("abort", cancel);
    };
    const receive = (event) => { if (finished(event)) { end(); resolve(event.params.turn); } };
    const fail = (error) => { end(); reject(error); };
    const cancel = () => fail(new Error("Codex model turn exceeded its time limit"));
    rpc.events.on("turn/completed", receive);
    rpc.events.on("fatal", fail);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

export function keeperForm(event) {
  const { params } = event;
  const fields = params?.requestedSchema?.properties;
  if (event.method !== elicitation || params?.serverName !== keeper || !formModes.has(params?.mode) ||
      params?.requestedSchema?.type !== "object" || !fields) return null;
  if (Object.keys(fields).length === 0) return "native";
  if (fields.decision?.enum?.includes("approve") && fields.confirmation?.minLength === 8) return "digest";
  return null;
}

function rawResult(call) {
  if (call?.status !== "completed" || call.result?.isError) return null;
  if (call.result?.structuredContent) return call.result.structuredContent;
  try { return JSON.parse(call.result?.content?.find((value) => value.type === "text")?.text); }
  catch { return null; }
}

export function previewForReview(event, calls) {
  const mode = keeperForm(event);
  const changeset = /Changeset:\s+(\S+)/i.exec(event.params.message)?.[1];
  const digest = /Digest:\s+(sha256:[a-f0-9]{64})/.exec(event.params.message)?.[1];
  if (!mode || !changeset || !digest) return null;
  const pages = calls.map((call) => ({ call, result: rawResult(call) }))
    .filter(({ result }) => result?.changesetId === changeset && result.diffDigest === digest);
  const first = pages.find(({ call }) => call.tool === "preview_update");
  if (!first || (mode === "native" &&
      (!Array.isArray(first.result.approvalPreview?.records) || !Array.isArray(first.result.approvalPreview?.files)))) return null;
  const reviewed = [first.result];
  for (const { call, result } of pages) {
    const last = reviewed.at(-1);
    if (call.tool === "read_preview" && !last.complete && last.nextCursor && call.arguments?.cursor === last.nextCursor) {
      reviewed.push(result);
    }
  }
  const complete = reviewed.at(-1).complete === true;
  return mode === "native" || complete ? { pages: reviewed, complete, changeset, digest } : null;
}

async function reviewPreview(event, captured, ask, mode, nextPage) {
  const preview = previewForReview(event, readTelemetry(captured).keeperCalls);
  const declined = { action: "decline", content: null };
  if (!preview) return declined;
  if (mode === "native") {
    process.stdout.write(event.params.message + "\n");
    let decision = await ask("Type accept to approve, diff to view the complete diff, or enter to decline: ");
    if (decision === "diff") {
      const pages = [...preview.pages];
      const seen = new Set();
      let last = pages.at(-1);
      while (!last.complete) {
        if (!last.nextCursor || seen.size >= 64 || seen.has(last.nextCursor)) return declined;
        seen.add(last.nextCursor);
        last = await nextPage(preview.changeset, last.nextCursor);
        if (!last || last.changesetId !== preview.changeset || last.diffDigest !== preview.digest) return declined;
        pages.push(last);
      }
      for (const page of pages) process.stdout.write(page.diff + "\n");
      decision = await ask("Type accept to approve or enter to decline: ");
    }
    return decision === "accept" ? { action: "accept", content: {} } : declined;
  }
  for (const page of preview.pages) process.stdout.write(page.diff + "\n");
  process.stdout.write(event.params.message + "\n");
  const decision = await ask("Type approve after reviewing the full preview, or enter to decline: ");
  if (decision !== "approve") return declined;
  const confirmation = await ask("Type the eight-character digest shown above: ");
  if (!/^[a-f0-9]{8}$/.test(confirmation)) return declined;
  return { action: "accept", content: { decision, confirmation } };
}

export async function runModel(options) {
  const captured = [];
  const humanReplies = [];
  let timedOut = false;
  let pendingReview = false;
  let humanWaitMs = 0;
  let manualFollowUps = 0;
  let operatorPreviewReads = 0;
  let modelDurationMs = null;
  let turnStatus = null;
  let resolvedModel = null;
  let resolvedSandbox = null;
  let error = null;
  let started;
  try {
    await withAppServer({ ...options, observe: (event) => captured.push(event) }, async (rpc) => {
      const opened = await rpc.request("thread/start", {
        cwd: options.cwd, model: options.model, allowProviderModelFallback: false,
        approvalPolicy: "never", sandbox: "workspace-write", ephemeral: true
      });
      resolvedModel = opened.model;
      if (options.model !== resolvedModel) throw new Error("Requested " + options.model + ", got " + resolvedModel);
      resolvedSandbox = opened.sandbox;
      if (opened.approvalPolicy !== "never" || resolvedSandbox?.type !== "workspaceWrite" || resolvedSandbox.networkAccess) {
        throw new Error("Codex did not activate the expected network-disabled workspace-write sandbox and no host approvals");
      }
      const skills = await rpc.request("skills/list", { cwds: [options.cwd], forceReload: true });
      const keeperSkills = (skills.data ?? []).flatMap((group) => group.skills ?? []).filter((item) => item.enabled !== false &&
        ["distill-project-design", "project-design-context"].includes(item.name));
      const mcp = await rpc.request("mcpServerStatus/list", { threadId: opened.thread.id, detail: "toolsAndAuthOnly", limit: 100 });
      const keeperServer = mcp.data?.find((item) => item.name === keeper);
      const expectedTools = ["get_settings", "query_context", "query_history", "preview_update", "apply_update", "validate_pack"];
      if (options.expectKeeper ? !expectedTools.every((name) => keeperServer?.tools?.[name]) ||
          !["distill-project-design", "project-design-context"].every((name) => keeperSkills.some((item) => item.name === name))
        : keeperSkills.length !== 0 || keeperServer != null) {
        throw new Error("Codex did not expose the expected Keeper tools and skills for this arm");
      }
      const prompt = options.interactive ? createPrompt({ input: process.stdin, output: process.stdout }) : null;
      const limit = AbortSignal.timeout(options.waitMs);
      let chain = Promise.resolve();
      const ask = async (message) => {
        if (!prompt) return "";
        const before = performance.now();
        try { return (await prompt.question(message, { signal: limit })).trim(); }
        finally { humanWaitMs += performance.now() - before; }
      };
      const nextPage = async (changesetId, cursor) => {
        const before = performance.now();
        operatorPreviewReads++;
        try {
          const result = await rpc.request("mcpServer/tool/call", {
            server: keeper, threadId: opened.thread.id, tool: "read_preview",
            arguments: { root: options.cwd, changesetId, cursor }
          });
          const page = rawResult({ status: "completed", result });
          captured.push({ method: "benchmark/operator-read-preview", params: {
            changesetId, diffDigest: page?.diffDigest, complete: page?.complete
          } });
          return page;
        } finally { humanWaitMs += performance.now() - before; }
      };
      rpc.events.on("server-request", (event) => {
        chain = chain.then(async () => {
          const mode = keeperForm(event);
          if (mode) {
            const answer = options.interactive ? await reviewPreview(event, captured, ask, mode, nextPage) : { action: "decline", content: null };
            pendingReview ||= answer.action !== "accept";
            humanReplies.push({ method: event.method, action: answer.action });
            rpc.reply(event.id, answer);
          } else if (event.method === elicitation) {
            pendingReview = true;
            rpc.reply(event.id, { action: "decline", content: null });
          } else if (event.method === userInput) {
            const answers = {};
            if (options.interactive) {
              for (const question of event.params.questions ?? []) {
                process.stdout.write(JSON.stringify(question, null, 2) + "\n");
                const answer = await ask("Your answer, or enter to leave unanswered: ");
                if (answer) answers[question.id] = { answers: [answer] };
              }
            }
            pendingReview ||= Object.keys(answers).length === 0;
            humanReplies.push({ method: event.method, action: Object.keys(answers).length ? "answered" : "unanswered" });
            rpc.reply(event.id, { answers });
          } else {
            rpc.reject(event.id);
          }
        }).catch((failure) => { error ??= failure.message; });
      });
      try {
        started = performance.now();
        let next = options.prompt;
        while (next) {
          const response = await rpc.request("turn/start", {
            threadId: opened.thread.id, input: textInput(next), model: options.model, effort: options.effort, serviceTierForTurn: "default"
          });
          const turn = await waitForTurn(rpc, response.turn.id, captured, limit);
          await chain;
          turnStatus = turn.status;
          if (turn.error) error = turn.error.message;
          const reroute = captured.findLast(({ method, params }) => method === "model/rerouted" && params?.turnId === turn.id);
          if (reroute) {
            resolvedModel = reroute.params.toModel;
            error = "Codex rerouted this run from " + options.model + " to " + resolvedModel;
          }
          next = "";
          if (prompt && turnStatus === "completed" && manualFollowUps < 4 &&
              !readTelemetry(captured).keeperCalls.some((call) => call.tool === "apply_update" &&
                call.status === "completed" && call.result?.structuredContent?.applied === true)) {
            process.stdout.write(readTelemetry(captured).final + "\n");
            next = await ask("If the assistant asks for a decision, type your reply, or enter to finish: ");
            if (next) manualFollowUps++;
          }
        }
      } finally {
        timedOut = limit.aborted;
        prompt?.close();
      }
    });
  } catch (failure) {
    error ??= failure.message;
  } finally {
    if (started !== undefined) modelDurationMs = Math.max(0, Math.round(performance.now() - started - humanWaitMs));
  }
  return {
    captured, telemetry: readTelemetry(captured),
    execution: { turnStatus, error, resolvedModel, resolvedSandbox, timedOut, pendingReview, humanReplies, manualFollowUps, operatorPreviewReads,
      modelDurationMs, humanWaitMs: started === undefined ? null : Math.round(humanWaitMs) }
  };
}
