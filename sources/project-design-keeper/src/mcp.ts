import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { previewLabel } from "./changesets/approval-preview.js";
import type { ApplyAuthorization, ChangesetApprovalBinding } from "./security/approval.js";
import {
  assertArrayWithin,
  assertSerializedWithin,
  assertStringWithin,
  assertToolResultBudget,
  keeperLimits,
  resolveKeeperLimits,
  mcpToolResultBudgetBytes
} from "./security/limits.js";

export const serverInstructions = "Use query_context with view brief for a compact read when project-design context is requested. For a requested write, read get_settings, scan or search the relevant evidence, preview the update, review approvalPreview and conflicts, then apply the unexpired change-set. Use read_preview when more diff detail is needed. Normal mode asks for one confirmation in the apply_update form. Saved Easy mode applies the same automatic checks without the form. Never enable Easy to work around errors. Use open_settings only when the user requests settings, detect_drift before refreshes, and validate_pack before completion.";

export interface McpKeeperService {
  scanScope(input: Record<string, unknown>): Promise<object>;
  searchEvidence(input: Record<string, unknown>): Promise<object>;
  detectDrift(input: Record<string, unknown>): Promise<object>;
  queryContext(input: Record<string, unknown>): Promise<object>;
  queryHistory(input: Record<string, unknown>): Promise<object>;
  analyzeRedundancy(input: Record<string, unknown>): Promise<object>;
  previewUpdate(input: Record<string, unknown>): Promise<object>;
  inspectChangesetForApproval(input: Record<string, unknown>): Promise<ChangesetApprovalBinding>;
  issueApplyAuthorization(binding: ChangesetApprovalBinding, requestIdentity: object): ApplyAuthorization;
  applyUpdate(input: Record<string, unknown>, authorization?: ApplyAuthorization, requestIdentity?: object): Promise<object>;
  validatePack(input: Record<string, unknown>): Promise<object>;
  getSettings?(): Promise<{ easyMode: boolean; maxUpdateMiB: number; revision: string }>;
  openSettings?(): Promise<object>;
  readPreview?(input: Record<string, unknown>): Promise<object>;
  closeSettings?(): Promise<void>;
}

function boundedString(maxBytes: number, minimum = 0) {
  return z.string().min(minimum).max(maxBytes).superRefine((value, context) => {
    try {
      assertStringWithin("MCP string", value, maxBytes);
    } catch (error) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: error instanceof Error ? error.message : "MCP string exceeds its byte limit" });
    }
  });
}

const nonemptyString = boundedString(4 * 1024, 1);
const nonemptyQuery = boundedString(32 * 1024, 1);
const queryString = boundedString(32 * 1024);
// The configured policy is enforced against final merged files in transactions.
// This schema is only the absolute wire ceiling, shared by all settings snapshots.
const proposedFileContent = boundedString(64 * 1024 * 1024);
const fingerprint = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const fingerprintRecord = z.record(fingerprint);
const snapshotInput = z.union([
  fingerprintRecord,
  z.object({ files: fingerprintRecord }).passthrough()
]);
const sourceRevisionInput = z.object({ files: fingerprintRecord }).passthrough();
const changesetAdapterInput = z.object({ changesetId: nonemptyString }).strict();
const stringOrStrings = z.union([nonemptyString, z.array(nonemptyString).nonempty().max(1_000)]);
const scopeFields = {
  root: nonemptyString.optional(),
  path: nonemptyString.optional()
};
const pageLimit = z.number().int().min(1).max(1000);

function scoped<T extends z.ZodRawShape>(shape: T) {
  return z.object({ ...scopeFields, ...shape }).strict();
}

const scanInput = scoped({
  previousSnapshot: snapshotInput.optional(),
  view: z.enum(["summary", "files", "evidence"]).optional(),
  cursor: nonemptyString.optional(),
  limit: pageLimit.optional()
});
const searchInput = scoped({
  query: nonemptyQuery,
  domain: stringOrStrings.optional(),
  domains: stringOrStrings.optional(),
  status: stringOrStrings.optional(),
  statuses: stringOrStrings.optional()
});
const driftInput = scoped({
  previousSnapshot: snapshotInput.optional(),
  sourceRevision: sourceRevisionInput.optional(),
  pack: z.record(z.unknown()).optional(),
  requiredEvidence: z.array(nonemptyString).max(keeperLimits.pack.maxEvidencePerRecord).optional(),
  view: z.enum(["summary", "details"]).optional(),
  cursor: nonemptyString.optional(),
  limit: pageLimit.optional()
});
const contextInput = scoped({
  query: queryString.optional(),
  paths: z.array(nonemptyString).max(1_000).optional(),
  path: nonemptyString.optional(),
  module: stringOrStrings.optional(),
  modules: stringOrStrings.optional(),
  view: z.enum(["brief"]).optional(),
  maxRecords: z.number().int().min(1).max(100).optional(),
  maxEvidence: z.number().int().min(1).max(500).optional()
});
const historyInput = z.object({
  root: nonemptyString,
  query: queryString.optional(),
  recordIds: z.array(nonemptyString).max(1_000).optional(),
  paths: z.array(nonemptyString).max(1_000).optional(),
  modules: z.array(nonemptyString).max(1_000).optional(),
  includeTombstones: z.boolean().optional(),
  cursor: nonemptyString.optional(),
  limit: z.number().int().min(1).max(500).optional()
}).strict();
const redundancyInput = z.object({
  root: nonemptyString,
  query: queryString.optional(),
  paths: z.array(nonemptyString).max(1_000).optional(),
  modules: z.array(nonemptyString).max(1_000).optional()
}).strict();
const validateInput = z.object({
  root: nonemptyString,
  pack: z.record(z.unknown())
}).strict();

const managedBlock = z.union([
  z.object({ recordId: nonemptyString, content: proposedFileContent }).strict(),
  z.object({ recordId: nonemptyString, delete: z.literal(true) }).strict()
]);
const expectedContentHash = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const requestedChange = z.union([
  z.object({
    path: nonemptyString,
    content: proposedFileContent,
    expectedContentHash: expectedContentHash.optional()
  }).strict(),
  z.object({
    path: nonemptyString,
    delete: z.literal(true),
    expectedContentHash: expectedContentHash.optional()
  }).strict(),
  z.object({
    path: nonemptyString,
    managedBlock,
    expectedContentHash: expectedContentHash.optional()
  }).strict()
]);
const previewInput = z.object({
  root: nonemptyString,
  path: nonemptyString.optional(),
  changes: z.array(requestedChange).nonempty().max(keeperLimits.preview.maxChanges),
  expectedContentHash: expectedContentHash.optional(),
  pack: z.record(z.unknown()).optional(),
  analysisId: nonemptyString.optional(),
  redundancyDecisions: z.array(z.object({
    candidateId: nonemptyString,
    decision: z.enum(["merge", "keep-separate", "defer"]),
    survivorId: nonemptyString.optional()
  }).strict()).nonempty().max(keeperLimits.redundancy.maxDecisions).optional()
}).strict();
const applyInput = z.object({
  root: nonemptyString,
  changesetId: nonemptyString.optional(),
  changeset: changesetAdapterInput.optional()
}).strict();

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false
} as const;
const previewAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false
} as const;
const applyAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false
} as const;

function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : "The keeper operation failed";
  const firstLine = raw.split(/\r?\n/u, 1)[0].trim();
  if (!firstLine) return "The keeper operation failed";
  const candidates = [
    /(?:^|[^A-Za-z0-9._/\\-])([A-Za-z]:[\\/])/u,
    /(?:^|[^A-Za-z0-9._/\\-])(\\\\[^\\/\s]+[\\/][^\\/\s]+)/u,
    /(?:^|[^A-Za-z0-9._/\\-])(\/\/[^/\s]+\/[^/\s]+)/u,
    /(?:^|[^A-Za-z0-9._/\\-])(\/(?!\/))/u
  ].map((pattern) => {
    const match = pattern.exec(firstLine);
    return match ? match.index + match[0].lastIndexOf(match[1]) : -1;
  }).filter((index) => index >= 0);
  if (candidates.length === 0) return firstLine;
  return `${firstLine.slice(0, Math.min(...candidates))}<absolute-path>`;
}

function requireScope(input: Record<string, unknown>): void {
  if (!input.root && !input.path) throw new Error("A repository root or path is required");
}

function scopedOperation(operation: (input: Record<string, unknown>) => Promise<object>) {
  return async (input: Record<string, unknown>): Promise<object> => {
    requireScope(input);
    return operation(input);
  };
}

function requireApplyChangeset(input: Record<string, unknown>): void {
  const adapter = input.changeset as Record<string, unknown> | undefined;
  if (!input.changesetId && !adapter?.changesetId) throw new Error("A changeset id is required");
}

function previewOperation(service: McpKeeperService) {
  return async (input: Record<string, unknown>): Promise<object> => {
    const settings = await service.getSettings?.();
    assertSerializedWithin("MCP arguments", input, resolveKeeperLimits({}, settings).mcpArgumentBytes);
    const changes = input.changes as Array<Record<string, unknown>>;
    const totalBytes = changes.reduce((total, change) => {
      if (typeof change.content === "string") return total + Buffer.byteLength(change.content, "utf8");
      const managedBlock = change.managedBlock as Record<string, unknown> | undefined;
      return total + (typeof managedBlock?.content === "string" ? Buffer.byteLength(managedBlock.content, "utf8") : 0);
    }, 0);
    const aggregateLimit = (settings?.maxUpdateMiB ?? 8) * 1024 * 1024;
    const fileLimit = settings?.easyMode ? aggregateLimit : keeperLimits.preview.maxFileBytes;
    for (const change of changes) {
      const block = change.managedBlock as Record<string, unknown> | undefined;
      const content = change.content ?? block?.content;
      if (typeof content === "string") assertStringWithin("Proposed file content", content, fileLimit);
    }
    if (totalBytes > aggregateLimit) {
      throw new Error(`Proposed file content exceeds the aggregate limit of ${aggregateLimit} bytes`);
    }
    return packOperation(service.previewUpdate)(input);
  };
}

function assertOptionalPackArrayWithin(label: string, value: unknown, maxItems: number): void {
  if (Array.isArray(value)) assertArrayWithin(label, value, maxItems);
}

function assertPackWithin(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const pack = value as Record<string, unknown>;
  assertOptionalPackArrayWithin("Pack documents", pack.documents, keeperLimits.pack.maxDocuments);
  assertOptionalPackArrayWithin("Pack records", pack.records, keeperLimits.pack.maxRecords);
  if (!Array.isArray(pack.records)) return;
  for (const record of pack.records) {
    if (!record || typeof record !== "object" || Array.isArray(record)) continue;
    const typedRecord = record as Record<string, unknown>;
    assertOptionalPackArrayWithin("Pack record evidence", typedRecord.evidence, keeperLimits.pack.maxEvidencePerRecord);
    assertOptionalPackArrayWithin("Pack record impact", typedRecord.impact, keeperLimits.pack.maxImpactPerRecord);
  }
}

function packOperation(operation: (input: Record<string, unknown>) => Promise<object>) {
  return async (input: Record<string, unknown>): Promise<object> => {
    if (input.pack !== undefined) assertPackWithin(input.pack);
    return operation(input);
  };
}

function toolResult(value: Record<string, unknown>) {
  assertToolResultBudget(value);
  const hardLimit = mcpToolResultBudgetBytes;
  const fullText = JSON.stringify(value, null, 2);
  const duplicated = {
    content: [{ type: "text" as const, text: fullText }],
    structuredContent: value
  };
  if (Buffer.byteLength(JSON.stringify(duplicated), "utf8") <= hardLimit - 1024) return duplicated;
  return {
    content: [{ type: "text" as const, text: "Structured result returned without text duplication to preserve the one MiB response budget." }],
    structuredContent: value
  };
}

function toolError(error: unknown) {
  const message = safeErrorMessage(error);
  const value = { error: message };
  return {
    ...toolResult(value),
    isError: true
  };
}

function registerTool(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: z.ZodTypeAny,
  annotations: typeof readOnlyAnnotations | typeof previewAnnotations | typeof applyAnnotations,
  operation: (input: Record<string, unknown>) => Promise<object>
): void {
  server.registerTool(name, { description, inputSchema, annotations }, async (input) => {
    try {
      if (name !== "preview_update" && name !== "validate_pack") assertSerializedWithin("MCP arguments", input, 8 * 1024 * 1024);
      return toolResult(await operation(input as Record<string, unknown>) as Record<string, unknown>);
    } catch (error) {
      return toolError(error);
    }
  });
}

function approvalMessage(binding: ChangesetApprovalBinding): string {
  const messageBytes = 1536;
  const root = previewLabel(binding.root, 160);
  const rootLabel = root.endsWith("…") ? `${root} (shortened)` : root;
  const preview = binding.approvalPreview;
  const records = preview?.records ?? [];
  const files = preview?.files.map((file) => `- ${file.action} ${file.path}`) ?? [];
  const compact = (value: string, maxBytes: number) => {
    const bytes = Buffer.from(value, "utf8");
    if (bytes.length <= maxBytes) return value;
    let end = maxBytes - 3;
    while ((bytes[end]! & 0xc0) === 0x80) end -= 1;
    return `${bytes.subarray(0, end).toString("utf8")}…`;
  };
  const render = (recordCount: number, fileCount: number, fieldBytes: number) => {
    const field = (value: string) => compact(value, fieldBytes);
    const shownRecords = records.slice(0, recordCount).flatMap((record) => [
      `- ${record.action[0].toUpperCase()}${record.action.slice(1)} ${field(record.id)}`,
      ...(record.before ? [`  Before: “${field(record.before)}”${record.beforeClassification ? ` (${field(record.beforeClassification)})` : ""}`] : []),
      ...(record.after ? [`  After: “${field(record.after)}”${record.afterClassification ? ` (${field(record.afterClassification)})` : ""}`] : []),
      ...(record.beforeScope ? [`  Previous scope: ${field(record.beforeScope)}`] : []),
      ...(record.afterScope ? [`  Scope: ${field(record.afterScope)}`] : []),
      ...(record.reason ? [`  Reason: ${field(record.reason)}`] : []),
      ...(record.detailsChanged ? ["  Managed record details changed."] : []),
      ...(record.previousImpact ? [`  Previous impact: ${field(record.previousImpact)}`] : []),
      ...(record.impact ? [`  Impact: ${field(record.impact)}`] : []),
      ...(record.additionalSuccessors ? [`  Additional replacements in the full diff: ${record.additionalSuccessors}`] : [])
    ]);
    const omittedRecords = (preview?.omittedRecords ?? 0) + records.length - recordCount;
    const omittedFiles = (preview?.omittedFiles ?? 0) + files.length - fileCount;
    return [
      "Approve these Project Design Keeper changes?",
      `Project: ${rootLabel}`,
      `Files: ${binding.summary.create} create, ${binding.summary.update} update, ${binding.summary.delete} delete`,
      `History: ${binding.archiveActions.archivedRecordIds.length} archive, ${binding.archiveActions.tombstonedRecordIds.length} tombstone. Separate semantic decisions: ${binding.semanticDecisionIds.length}`,
      ...(recordCount > 0 ? ["Design record changes:", ...shownRecords] : []),
      ...(omittedRecords > 0 ? [`Additional design record changes in the full diff: ${omittedRecords}`] : []),
      ...(fileCount > 0 ? ["Affected files:", ...files.slice(0, fileCount)] : []),
      ...(omittedFiles > 0 ? [`Additional files in the full diff: ${omittedFiles}`] : []),
      "The complete diff is available through read_preview.",
      `Changeset: ${binding.changesetId}`,
      `Digest: ${binding.diffDigest}`,
      `Expires: ${new Date(binding.expiresAt).toISOString()}`
    ].join("\n");
  };
  let recordCount = records.length;
  let fileCount = files.length;
  let message = render(recordCount, fileCount, 96);
  while (Buffer.byteLength(message, "utf8") > messageBytes && (fileCount > 1 || recordCount > 1)) {
    if (fileCount > 1) fileCount -= 1;
    else recordCount -= 1;
    message = render(recordCount, fileCount, 96);
  }
  if (Buffer.byteLength(message, "utf8") > messageBytes) {
    message = render(recordCount, fileCount, 56);
  }
  assertStringWithin("Approval message", message, messageBytes);
  return message;
}

function approvalRequestIdentity(extra: {
  requestId: string | number;
  sessionId?: string;
  authInfo?: { clientId?: string };
}): object {
  return Object.freeze({
    requestId: extra.requestId,
    ...(extra.sessionId !== undefined ? { sessionId: extra.sessionId } : {}),
    ...(extra.authInfo?.clientId !== undefined ? { clientId: extra.authInfo.clientId } : {})
  });
}

function validateElicitationApproval(result: { action: string; content?: Record<string, unknown> }): void {
  if (result.action === "decline") throw new Error("Apply approval was declined");
  if (result.action === "cancel") throw new Error("Apply approval was cancelled");
  if (result.action !== "accept") throw new Error("Apply approval action is malformed");
  if (result.content !== undefined &&
      (!result.content || typeof result.content !== "object" || Array.isArray(result.content) ||
        Object.keys(result.content).length > 0)) {
    throw new Error("Apply approval response content is malformed");
  }
}

function registerApplyTool(server: McpServer, service: McpKeeperService): void {
  server.registerTool("apply_update", {
    description: "Apply one unexpired change-set under its saved policy: human confirmation in normal mode, automatic authorization in Easy mode. All validation and recovery checks remain.",
    inputSchema: applyInput,
    annotations: applyAnnotations
  }, async (input, extra) => {
    try {
      assertSerializedWithin("MCP arguments", input, 8 * 1024 * 1024);
      const applyInputValue = input as Record<string, unknown>;
      requireApplyChangeset(applyInputValue);
      const binding = await service.inspectChangesetForApproval(applyInputValue);
      const requestIdentity = approvalRequestIdentity(extra);
      if (!binding.policy?.easyMode) {
        if (server.server.getClientCapabilities()?.elicitation?.form === undefined) {
          throw new Error("The connected client must support form elicitation for apply approval");
        }
        const message = approvalMessage(binding);
        const result = await server.server.elicitInput({
          mode: "form",
          message,
          requestedSchema: {
            type: "object",
            properties: {}
          }
        }, {
          signal: extra.signal,
          relatedRequestId: extra.requestId,
          timeout: 60_000
        });
        extra.signal.throwIfAborted();
        validateElicitationApproval(result);
      }
      extra.signal.throwIfAborted();
      const authorization = service.issueApplyAuthorization(binding, requestIdentity);
      return toolResult(await service.applyUpdate(
        applyInputValue,
        authorization,
        requestIdentity
      ) as Record<string, unknown>);
    } catch (error) {
      return toolError(error);
    }
  });
}

export function createMcpServer(service: McpKeeperService): McpServer {
  const server = new McpServer(
    { name: "project-design-keeper", version: "1.1.1" },
    { instructions: serverInstructions }
  );

  registerTool(server, "scan_scope", "Scan a repository scope and return a bounded summary or cursor-paged files/evidence for an immutable snapshot.", scanInput, readOnlyAnnotations, scopedOperation(service.scanScope));
  registerTool(server, "search_evidence", "Search repository evidence by query and optional design classifications.", searchInput, readOnlyAnnotations, scopedOperation(service.searchEvidence));
  registerTool(server, "detect_drift", "Compare current source evidence with a prior snapshot or design pack.", driftInput, readOnlyAnnotations, packOperation(scopedOperation(service.detectDrift)));
  registerTool(server, "query_context", "Return relevant design context for a task, path, or module. The brief view gives compact verified conclusions, evidence locations, and withholding status.", contextInput, readOnlyAnnotations, scopedOperation(service.queryContext));
  registerTool(server, "query_history", "Query stale, terminal, archived, and optionally tombstoned project-design knowledge.", historyInput, readOnlyAnnotations, service.queryHistory);
  registerTool(server, "analyze_redundancy", "Find deterministic semantic-redundancy candidates for explicit Agent and user decisions.", redundancyInput, readOnlyAnnotations, service.analyzeRedundancy);
  registerTool(server, "preview_update", "Validate a proposed managed update and store an expiring change-set in Keeper cache. Return approvalPreview, conflicts, and the first diff page. Use read_preview when more diff detail is needed.", previewInput, previewAnnotations, previewOperation(service));
  registerApplyTool(server, service);
  registerTool(server, "validate_pack", "Validate a project-design knowledge pack, links, records, evidence, and ownership metadata.", validateInput, readOnlyAnnotations, async input => {
    assertSerializedWithin("MCP arguments", input, resolveKeeperLimits({}, await service.getSettings?.()).mcpArgumentBytes);
    return packOperation(service.validatePack)(input);
  });
  registerTool(server, "get_settings", "Read the saved Keeper mode, aggregate update limit and settings revision. Does not change settings.", z.object({}).strict(), readOnlyAnnotations, async () => {
    if (!service.getSettings) throw new Error("Settings are unavailable in this service");
    return service.getSettings();
  });
  registerTool(server, "open_settings", "Open the clickable local Keeper settings panel when the user requests settings. The user saves changes in their browser; never change settings to bypass errors.", z.object({}).strict(), previewAnnotations, async () => {
    if (!service.openSettings) throw new Error("Settings panel is unavailable in this service");
    return service.openSettings();
  });
  registerTool(server, "read_preview", "Read the authenticated diff in bounded pages when more detail is needed. Follow nextCursor to retrieve the complete diff.", z.object({ root: nonemptyString, changesetId: nonemptyString, cursor: nonemptyString.optional() }).strict(), readOnlyAnnotations, async input => {
    if (!service.readPreview) throw new Error("Preview pagination is unavailable in this service");
    return service.readPreview(input);
  });
  const originalClose = server.close.bind(server);
  server.close = async () => { await service.closeSettings?.(); await originalClose(); };
  return server;
}

export async function connectStdioServer(service: McpKeeperService): Promise<McpServer> {
  const server = createMcpServer(service);
  await server.connect(new StdioServerTransport());
  return server;
}
