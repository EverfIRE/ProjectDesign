import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { rememberContext, sessionFrom } from "../../../luojian-mcp/src/profiles.mjs";
import { developmentProfile } from "./profile.js";
import { createSettingsStore } from "../settings/store.js";
import { hash, short, type Store } from "./state.js";
import { createDevelopment, type JoinedProject, type Mode } from "./service.js";
import { withLuojian } from "./transport.js";

// Read only the non-secret fields of a successful editor join. A login URL,
// project listing, failed join or read-only session is never an activation.
const receipt = z.object({
  projectId: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/),
  name: z.string().min(1).max(120),
  nickname: short,
  userId: short.optional(),
  origin: z.string().max(2048).optional(),
  profileRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  role: z.literal("editor"),
  revision: z.number().int().nonnegative().safe(),
  authProvider: z.enum(["local", "wps"]).default("local"),
  readOnlyProfile: z.literal(false),
  access: z.object({ mode: z.enum(["protected", "public-read", "open", "wps"]) })
});
function editorJoin(input: Record<string, unknown>): JoinedProject | undefined {
  if (input.tool_name !== "mcp__luojian__join_project") return;
  const args = z.object({ projectId: z.string(), codexRoot: z.string().optional() }).strict().safeParse(input.tool_input);
  const result = z
    .object({
      isError: z.literal(false).optional(),
      content: z.tuple([z.object({ type: z.literal("text"), text: z.string().max(524288) })])
    })
    .safeParse(input.tool_response);
  if (!args.success || !result.success) return;
  try {
    const joined = receipt.parse(JSON.parse(result.data.content[0].text));
    if (joined.projectId !== args.data.projectId || (joined.access.mode === "wps") !== (joined.authProvider === "wps"))
      return;
    const { projectId, name, nickname, userId, authProvider, revision, origin, profileRevision } = joined;
    return { projectId, name, nickname, userId, authProvider, revision, origin, profileRevision };
  } catch {
    return;
  }
}

export async function developmentHook(
  input: Record<string, unknown>,
  store?: Store,
  readMode: () => Promise<Mode> = createSettingsStore().read,
  online = withLuojian
): Promise<{
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: "UserPromptSubmit" | "PostToolUse"; additionalContext: string };
  decision?: "block";
  reason?: string;
}> {
  const event = input.hook_event_name;
  if (
    (event !== "UserPromptSubmit" && event !== "Stop" && event !== "PostToolUse") ||
    typeof input.cwd !== "string" ||
    input.agent_id
  )
    return {};
  if (!isAbsolute(input.cwd) || resolve(input.cwd) === homedir() || dirname(input.cwd) === input.cwd) return {};
  let revision: string | undefined;
  if (!store) {
    const sessionId = sessionFrom({ sessionId: input.session_id }, {});
    if (event === "UserPromptSubmit") await rememberContext(sessionId, input.cwd);
    const selected = await developmentProfile({ root: input.cwd, sessionId }, readMode);
    ({ store, online, readMode } = selected);
    revision = selected.view.revision;
  }
  const policy = await readMode();
  if (policy.hookEnabled === false) return {};
  const turn =
    typeof input.turn_id === "string" && input.turn_id ? hash([input.session_id, input.turn_id]).slice(0, 24) : "";
  let root = await store.find(input.cwd);
  let blocked = false;
  if (event === "PostToolUse") {
    const joined = editorJoin(input);
    if (!joined || root || (revision && joined.profileRevision !== revision)) return {};
    const keeper = createDevelopment(store, online, undefined, readMode);
    try {
      const result = await keeper.onJoin(input.cwd, joined);
      if (result.status !== "bound") return {};
      blocked = "blockers" in result && !!result.blockers?.length;
      root = await store.find(input.cwd);
    } catch {
      // Never put the original response, error body or login URL into a prompt.
      return {
        systemMessage:
          "Keeper 未完成自动绑定。请核对络简编辑身份、现有跟踪表和本机连接配置。可用 development_context 检查结果。"
      };
    } finally {
      keeper.close();
    }
  }
  if (!root) return {};
  const state = await store.read(root);
  if (!state.bindings.length) return {};
  const easy = policy.easyMode;
  const guidance = [
    "本地目录已绑定络简研发记录。按 Keeper 的 distill-project-design Skill 中 Luojian development workflow 执行。已有绑定优先，禁止因浏览其他项目而切换。",
    "用 development_context 读取关联任务。完成有实质结果的工作阶段，在最终回复前用 development_record 静默同步一次，只传脱敏的结论、证据与验证状态。禁止上传聊天、凭据及原始文件。",
    "若没有实际进展、仅答疑、用户禁止同步或归属不明确则跳过。记录敏感事项或修改他人文档需复核，不能代点。",
    state.bindings.some(b => b.tracker)
      ? "已复用项目任务表。用 development_context 核对已有任务号、知识页、归属目录和 blockers。只按证据提炼目标、取舍、验证、阻塞、交付和下一步。更新知识用 progress.knowledge 指定 pageId 或明确的 system、directory、title。不要另建跟踪表。仅 saved 表示已核实，queued 表示本地待发。"
      : "",
    easy
      ? "Easy 模式下，本人的决策、已实际发生的验收和自己的更正也静默记录，不要代替用户做决定或验收。"
      : "以 Keeper get_settings 为准，普通模式下决策、验收和更正需复核。",
    turn ? "本轮 turn 为 " + turn + "。" : "",
    state.pending.some((item) => !item.reasons.length) ? "有未同步记录，先用 development_retry 重试。" : ""
  ].join(" ");
  if (event === "UserPromptSubmit" || event === "PostToolUse") {
    return {
      ...(blocked && { systemMessage: "Keeper 已在本地绑定项目任务表。存在不符合项目规则的引用页，记录将暂存。请用 development_context 核对 blockers。" }),
      hookSpecificOutput: { hookEventName: event, additionalContext: guidance }
    };
  }
  if (
    !turn ||
    input.stop_hook_active ||
    state.receipts.some((e) => e.turn === turn) ||
    state.pending.some((e) => e.turn === turn)
  )
    return {};
  // Only detect a missing milestone locally. Never send assistant text or read a transcript.
  const last = String(input.last_assistant_message ?? "").slice(0, 8192);
  if (
    !/(?:已(?:实现|修复|提交|验证|生成|更新|完成|定位|交付|复现|验收|决定)|测试通过|构建失败|遇到阻塞|\b(?:implemented|fixed|reproduced|tests passed|blocked by|delivered|accepted|decided)\b)/iu.test(
      last
    )
  )
    return {};
  return { decision: "block", reason: guidance + " 若已处理、无有效成果或不可用，直接结束。请勿重复写入。" };
}

export async function runDevelopmentHook() {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const raw of process.stdin) {
      size += raw.length;
      if (size > 2_097_152) throw Error();
      chunks.push(raw);
    }
    const result = await developmentHook(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    process.stdout.write(JSON.stringify(result) + "\n");
  } catch {
    process.stdout.write(
      JSON.stringify({ systemMessage: "Keeper 未能完成研发记录检查，请用 development_context 核对状态。" }) + "\n"
    );
  }
}
