import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const recordLimit = 4;
const fileLimit = 4;
const displayBytes = 96;
const previewText = z.string().min(1).max(displayBytes);
const fileActionSchema = z.enum(["create", "update", "delete"]);
const recordActionSchema = z.enum(["added", "changed", "replaced", "retired", "deleted", "archived", "tombstoned"]);
const approvalPreviewRecordSchema = z.object({
  action: recordActionSchema,
  id: previewText,
  before: previewText.optional(),
  after: previewText.optional(),
  previousImpact: previewText.optional(),
  impact: previewText.optional(),
  reason: previewText.optional(),
  beforeClassification: previewText.optional(),
  afterClassification: previewText.optional(),
  beforeScope: previewText.optional(),
  afterScope: previewText.optional(),
  detailsChanged: z.literal(true).optional(),
  additionalSuccessors: z.number().int().nonnegative().optional()
}).strict();

export const approvalPreviewSchema = z.object({
  records: z.array(approvalPreviewRecordSchema).max(recordLimit),
  omittedRecords: z.number().int().nonnegative(),
  files: z.array(z.object({ action: fileActionSchema, path: previewText }).strict()).max(fileLimit),
  omittedFiles: z.number().int().nonnegative()
}).strict();

export type ApprovalPreview = z.infer<typeof approvalPreviewSchema>;
type RecordChange = z.infer<typeof approvalPreviewRecordSchema>;

// Keep project-provided text inside one display line and neutralize format controls
// and Markdown links. The complete diff still carries the original source text.
export function previewLabel(value: string, maxBytes = displayBytes): string {
  let text = "";
  let byteLength = 0;
  for (const character of value.trim()) {
    const escaped = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u0000-\u001f<>`\[\]\\]/u.test(character)
      ? `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`
      : character;
    const bytes = Buffer.byteLength(escaped, "utf8");
    if (byteLength + bytes > maxBytes - 3) return `${text}…`;
    text += escaped;
    byteLength += bytes;
  }
  return text;
}

function recordObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function packRecords(pack: Record<string, unknown> | undefined): Map<string, Record<string, unknown>> {
  const result = new Map<string, Record<string, unknown>>();
  if (!Array.isArray(pack?.records)) return result;
  for (const value of pack.records) {
    const record = recordObject(value);
    if (record && typeof record.id === "string" && typeof record.statement === "string") result.set(record.id, record);
  }
  return result;
}

function label(value: unknown): string | undefined {
  return (typeof value === "string" && previewLabel(value)) || undefined;
}

function recordImpact(record: Record<string, unknown> | undefined): string | undefined {
  const values = stringList(record?.impact).filter((value) => value.trim());
  if (values.length === 0) return undefined;
  const suffix = values.length > 1 ? ` (+${values.length - 1} more)` : "";
  return previewLabel(values[0], displayBytes - Buffer.byteLength(suffix)) + suffix;
}

function classification(record: Record<string, unknown> | undefined): string | undefined {
  const fields = [record?.strength, record?.approval, record?.status];
  return label(fields.filter((field): field is string => typeof field === "string").join(" / "));
}

const scopeFields = ["domain", "scope", "module", "modules", "path", "paths", "kind"] as const;

function recordScope(record: Record<string, unknown>): string | undefined {
  return label(scopeFields.flatMap((field) => {
    const value = record[field];
    return typeof value === "string" ? [value] : stringList(value);
  }).join(" / "));
}

function recordDetails(
  action: RecordChange["action"],
  id: string,
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
  transitionReason?: unknown,
  additionalSuccessors = 0
): RecordChange {
  const impact = recordImpact(after ?? before);
  const previousImpact = before && after && !isDeepStrictEqual(before.impact, after.impact)
    ? recordImpact(before)
    : undefined;
  const reason = label(transitionReason ?? after?.rationale ?? before?.rationale);
  const beforeClassification = classification(before);
  const afterClassification = classification(after);
  const scopeChanged = before && after && scopeFields.some((field) => !isDeepStrictEqual(before[field], after[field]));
  const beforeScope = scopeChanged ? recordScope(before) : undefined;
  const afterScope = scopeChanged ? recordScope(after) : undefined;
  return {
    action,
    id: previewLabel(id),
    ...(before && { before: label(before.statement) }),
    ...(after && { after: label(after.statement) }),
    ...(impact && { impact }),
    ...(previousImpact && { previousImpact }),
    ...(reason && { reason }),
    ...(beforeClassification && { beforeClassification }),
    ...(afterClassification && { afterClassification }),
    ...(beforeScope && { beforeScope }),
    ...(afterScope && { afterScope }),
    ...(additionalSuccessors > 0 && { additionalSuccessors })
  };
}

function changedRule(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const fields = ["statement", "impact", "strength", "approval", "status", "rationale", ...scopeFields] as const;
  return fields.some((field) => !isDeepStrictEqual(before[field], after[field]));
}

export function buildApprovalPreview(
  files: Array<{ path: string; delete?: true; previousHash: string | null }>,
  previousPack?: Record<string, unknown>,
  candidatePack?: Record<string, unknown>,
  archiveActions?: { archivedRecordIds: string[]; tombstonedRecordIds: string[] },
  changedDetails?: ReadonlySet<string>
): ApprovalPreview {
  const before = packRecords(previousPack);
  const after = packRecords(candidatePack);
  const matches: RecordChange[] = [];
  if (candidatePack) {
    const archived = new Set(archiveActions?.archivedRecordIds);
    const tombstoned = new Set(archiveActions?.tombstonedRecordIds);
    const replacements = new Map<string, string>();
    for (const [id, record] of after) {
      if (typeof record.supersedes === "string") replacements.set(record.supersedes, id);
    }
    for (const [id, previous] of before) {
      const next = after.get(id);
      const previousLifecycle = recordObject(previous.lifecycle);
      const lifecycle = recordObject(next?.lifecycle);
      const relationship = next?.supersededBy ?? replacements.get(id);
      const newlyTerminal = lifecycle?.state === "terminal" && previousLifecycle?.state !== "terminal";
      const newSuccessor = typeof relationship === "string" && relationship !== previous.supersededBy &&
        !(replacements.get(id) === relationship && before.get(relationship)?.supersedes === id);
      const successorIds = newlyTerminal ? stringList(lifecycle?.successorIds) : newSuccessor ? [relationship] : [];
      if (successorIds.length > 0) {
        const successor = after.get(successorIds[0]);
        matches.push(recordDetails("replaced", id, previous, successor, lifecycle?.reason ?? "superseded", successorIds.length - 1));
      } else if (newlyTerminal || (next?.status === "superseded" && previous.status !== "superseded")) {
        matches.push(recordDetails("retired", id, previous, undefined, lifecycle?.reason ?? "superseded"));
      } else if (!next) {
        const action = tombstoned.has(id) ? "tombstoned" : archived.has(id) ? "archived" : "deleted";
        matches.push(recordDetails(action, id, previous));
      } else {
        const detailsChanged = changedDetails?.has(id);
        if (detailsChanged || changedRule(previous, next)) {
          matches.push({ ...recordDetails("changed", id, previous, next), ...(detailsChanged && { detailsChanged: true }) });
        }
      }
    }
    for (const id of tombstoned) {
      if (!before.has(id)) matches.push(recordDetails("tombstoned", id));
    }
    for (const id of archived) {
      if (!before.has(id) && !tombstoned.has(id)) matches.push(recordDetails("archived", id));
    }
    for (const [id, next] of after) {
      if (!before.has(id)) matches.push(recordDetails("added", id, undefined, next));
    }
  }
  const actionPriority = recordActionSchema.options.slice().reverse();
  const isNormative = (change: RecordChange) => [change.beforeClassification, change.afterClassification]
    .some((classification) => /^(?:required|preferred) \/ confirmed\b/u.test(classification ?? ""));
  matches.sort((left, right) => actionPriority.indexOf(left.action) - actionPriority.indexOf(right.action) ||
    Number(isNormative(right)) - Number(isNormative(left)) ||
    left.id.localeCompare(right.id, "en-US"));
  return {
    records: matches.slice(0, recordLimit),
    omittedRecords: Math.max(0, matches.length - recordLimit),
    files: files.slice(0, fileLimit).map((file) => ({
      path: previewLabel(file.path),
      action: file.delete ? "delete" : file.previousHash ? "update" : "create"
    })),
    omittedFiles: Math.max(0, files.length - fileLimit)
  };
}
