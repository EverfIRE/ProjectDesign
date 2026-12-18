import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";
import { developmentStore, hash, type Store } from "./state.js";

export async function developmentHook(input: Record<string, unknown>, store: Store = developmentStore()) {
  if (
    !["UserPromptSubmit", "Stop"].includes(String(input.hook_event_name)) ||
    typeof input.cwd !== "string" ||
    input.agent_id
  )
    return {};
  // Codex can also start outside of a project. These folders cannot be bound.
  if (!isAbsolute(input.cwd) || resolve(input.cwd) === homedir() || dirname(input.cwd) === input.cwd) return {};
  const root = await store.find(input.cwd);
  if (!root) return {};
  const state = await store.read(root);
  if (!state.bindings.length) return {};
  const turn =
    typeof input.turn_id === "string" && input.turn_id ? hash([input.session_id, input.turn_id]).slice(0, 24) : "";
  const guidance = [
    "本地工程已绑定络简研发记录。按 project-design-keeper 的 distill-project-design Skill 中 Luojian development workflow 执行。",
    "开发前用 development_context 读取关联任务。完成有实质结果的工作阶段，在最终回复前用 development_record 同步一次，只传脱敏的工作结论、证据与验证状态。",
    "若没有实际进展、仅答疑、用户禁止同步或归属不明确则跳过。重大决策、验收、敏感信息和修改他人文档需由本人在确认页核准，不能代点。",
    turn ? "本轮 turn 为 " + turn + "。" : "",
    state.pending.some((item) => !item.reasons.length) ? "有未同步记录，先用 development_retry 重试。" : ""
  ].join(" ");
  if (input.hook_event_name === "UserPromptSubmit") {
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: guidance } };
  }
  if (
    !turn ||
    input.stop_hook_active ||
    state.receipts.some((e) => e.turn === turn) ||
    state.pending.some((e) => e.turn === turn)
  )
    return {};
  // Stop never forwards assistant text or reads transcripts. Ask the agent for
  // one structured result only when its final answer suggests concrete work.
  const last = String(input.last_assistant_message ?? "").slice(0, 8192);
  if (
    !/(?:已(?:实现|修复|提交|验证|生成|更新|完成|定位|交付|复现)|测试通过|构建失败|遇到阻塞|\b(?:implemented|fixed|reproduced|tests passed|blocked by|delivered)\b)/iu.test(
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
    process.stdout.write(JSON.stringify({ systemMessage: "Keeper 未能检查本机研发绑定，未发送工作内容。" }) + "\n");
  }
}
