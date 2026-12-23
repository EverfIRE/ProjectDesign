import { resolveEvidence } from "../../../luojian-mcp/src/local-documents.mjs";
import { progressPlan } from "./plan.js";
import { checkText, reviewReasons } from "./state.js";
import type { Plan, Progress, Snapshot, Target } from "./types.js";

export type EvidenceDocs = Awaited<ReturnType<typeof resolveEvidence>>;

// Resolve against the final knowledge-page route. Rebuild from the untouched
// snapshot so both the Keeper signature and read-back proof include the links.
export async function documentedPlan(root: string, snapshot: Snapshot, target: Target,
  event: Progress, confirmed: boolean): Promise<Plan> {
  const base = progressPlan(snapshot, target, event, confirmed);
  if (base.duplicate || !event.evidence.some(v => /\.\w+$/u.test(v))) return base;
  const pageId = target.tracker
    ? base.proof?.pages.find(p => p.blocks.some(([id]) => id.startsWith("lj_note_")))?.id
    : target.pageId;
  if (!pageId || (!target.tracker && !base.steps.some(s =>
    String(s.args.blockId ?? s.args.id).startsWith("pdk_log_")))) return base;
  const pages = snapshot.project.pages.concat(base.steps.filter(s => s.action === "page.create").map(s => s.args));
  const docs = await resolveEvidence({ ...snapshot.project, pages }, pageId, event.evidence, root, snapshot.markdownResources);
  if (!docs.links.size) return base;
  try { checkText(docs.steps); } catch { return base; }
  const plan = progressPlan(snapshot, target, event, confirmed, docs);
  const sensitive = reviewReasons({ ...event, details: JSON.stringify(docs.steps) }, false, true);
  plan.reasons = [...new Set([...plan.reasons, ...sensitive])];
  return plan;
}
