import { z } from "zod";
import { key, Problem } from "./config.mjs";
import { object, project, revision } from "./content.mjs";

// This optional WPS feature exists only on the collaboration socket. Use a
// dedicated MCP login so a borrowed browser connection is never displaced.
export function registerReminders(tool, client) {
  tool("edit_with_reminders", "WPS only. Save contact edits with explicit recipient reminders over the collaboration socket. Requires an MCP-owned WPS login. Use apply_changes for ordinary edits.", {
    ...project, expectedRevision: revision, requestId: key, ops: z.array(object).min(1),
    contactReminders: z.array(z.object({
      sourceId: z.string().describe("resource:<resourceId> or page:<pageId>:<blockId>"),
      tableId: key, recordId: key, fieldId: key, recipientIds: z.array(z.string()).min(1)
    }).strict()).min(1)
  }, async ({ projectId, expectedRevision, requestId, ops, contactReminders }, signal) => {
    const { clientId, token, authProvider } = client.session(projectId, true);
    if (authProvider !== "wps" || !clientId) throw new Problem("WPS_LOGIN_REQUIRED", "Join with a WPS identity first.");
    if (!ops.every(op => ["resource:update", "block:update"].includes(op.kind) && op.expected?.smartTable && op.patch?.smartTable)) {
      throw new Problem("EXPECTED_CONTENT", "Only smartTable updates with expected content can include contact reminders.");
    }
    await client.project(projectId, "/operations", {
      signal, write: true, method: "POST", body: { ops, requestId, expectedRevision, dryRun: true }
    });
    const socket = new WebSocket(client.config.url.replace(/^http/, "ws") + "/ws");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => reject(new Problem("TRANSPORT", "Contact edit not confirmed. Check saved content before retrying."));
        deadline.addEventListener("abort", fail, { once: true });
        socket.onclose = socket.onerror = fail;
        socket.onopen = () => socket.send(JSON.stringify({ type: "hello", projectId, clientId, token, projectEncoding: "compact" }));
        socket.onmessage = event => {
          let message;
          try { message = JSON.parse(event.data); } catch { return fail(); }
          if (message.type === "error") return reject(new Problem(message.code, message.message));
          if (message.type === "snapshot") {
            if (message.project?.revision !== expectedRevision || message.recentOpIds?.includes(requestId)) {
              return reject(new Problem("STALE_REVISION", "Recheck revision and request ID before sending reminders."));
            }
            socket.send(JSON.stringify({ type: "op", opId: requestId, baseRevision: expectedRevision, ops, contactReminders }));
          } else if (message.type === "update" && message.clientId === clientId && message.opId === requestId) {
            resolve({ projectId, requestId, revision: message.changes?.revision ?? message.project?.revision,
              contactReminder: message.contactReminder, smartNotificationRecipientCount: message.smartNotificationRecipientCount });
          }
        };
      });
    } finally { socket.close(); }
  }, "write");
}
