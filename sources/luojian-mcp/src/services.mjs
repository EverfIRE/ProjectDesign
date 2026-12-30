import { z } from "zod";
import { key, Problem } from "./config.mjs";
import { project, query, object, part, slice } from "./content.mjs";

// Only fixed project endpoints can receive the session. Never accept a caller URL or headers.
const reads = [
  "plugin-rules", "ai-delegations", "smart-notifications", "smart-notifications/recipients",
  "smart-button-messages", "smart-button-scripts", "smart-button-delays", "smart-field-templates/enterprise",
  "wps-enterprise-contacts", "wps-partner-contacts", "smart-departments",
  "wps-cloud-files/status", "wps-cloud-files", "wps-cloud-relations/status", "wps-cloud-relations",
  "wps-cloud-relations/wiki/status", "wps-cloud-relations/wiki"
];
const queries = [
  "spreadsheets/evaluate", "plots/evaluate", "smart-tables/query", "boards/query", "render/layout",
  "smart-person-info", "wps-cloud-files/select", "wps-cloud-relations/select", "wps-cloud-relations/wiki/select"
];
const updates = [
  "plugin-rules", "smart-notifications/read", "smart-notifications/cancel-contact",
  "smart-field-templates/enterprise", "smart-field-templates/enterprise/unshare",
  "smart-button-delays", "smart-button-messages", "smart-button-scripts", "wps-cloud-relations/read"
];
const pluginId = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);

export function registerServices(tool, client) {
  tool("extension_type", "Read a signed resource contract from an enabled extension before editing extension data.", {
    pluginId, resourceType: pluginId, dataVersion: z.number().int().min(1).max(99999), ...slice
  }, async ({ pluginId, resourceType, dataVersion, ...range }, signal) => part(client,
    await client.request(`plugins/${pluginId}/types/${resourceType}/${dataVersion}`, { signal }), range));

  tool("query_service", "Inspect project rules, grants, notification inbox, delay status or WPS services. Supply requestId only for a delay.", {
    ...project, service: z.enum(reads), query, requestId: key.optional(), ...slice
  }, async ({ projectId, service, query, requestId, ...range }, signal) => {
    if ((service === "smart-button-delays") !== Boolean(requestId)) throw new Problem("INPUT", "Check delay requestId.");
    const path = "/" + service + (requestId ? "/" + requestId : "");
    return part(client, await client.project(projectId, path, { legacy: true, signal, query }), range);
  });

  tool("evaluate", "Query boards, tables, formulas, layouts or authorized lookups. boards/query takes pageId or resourceId in body, with optional elementId(s), frameId, tags, kinds, connectedTo, direction, depth, format, offset, expectedRevision. Use catalog section openapi for parameters.", {
    ...project, service: z.enum(queries), body: object, ...slice
  }, async ({ projectId, service, body, ...range }, signal) => part(client,
    await client.project(projectId, "/" + service, {
      legacy: !/^(spreadsheets|plots|smart-tables|boards|render)\//.test(service), method: "POST", signal, body
    }), range));

  tool("update_service", "Modify project rules, notifications, templates or execute a configured button or WPS operation. Messages, scripts and external effects require explicit user intent.", {
    ...project, service: z.enum(updates), body: object
  }, async ({ projectId, service, body }, signal) => part(client,
    await client.project(projectId, "/" + service, {
      legacy: true, write: true, method: "POST", signal, body
    })), "write");

  tool("revoke_grant", "Revoke a specific remote AI delegation as an authorized manager.", {
    ...project, grantId: z.string().regex(/^ai_[a-f0-9]{32}$/)
  }, ({ projectId, grantId }, signal) => client.project(projectId, "/ai-delegations/" + grantId, {
    signal, legacy: true, write: true, method: "DELETE"
  }), "write");
}
