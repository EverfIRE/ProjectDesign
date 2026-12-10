---
name: distill-project-design
description: Use when asked to initialize, refresh, audit, or retrieve Project Design Keeper knowledge, or when a confirmed long-term design change has been implemented and verified.
---

# Distill Project Design

Maintain evidence-backed project knowledge. For ordinary development in a project with a Keeper pack, follow the project-local context skill and retrieve only relevant design decisions. This workflow covers explicit maintenance and synchronization of verified design changes.

## Select the operation

Use `get_settings` before maintenance. Use `open_settings` when the user asks to configure Keeper. Follow the user's language while preserving source identifiers. Match the operation and evidence scope to the request:

- `initialize` or `refresh`: prepare a managed update. Use `detect_drift` before refreshing and update the project-local Skill in the same transaction as described below.
- `audit` or context-only `distill`: read and report. Call `validate_pack` for an audit. Preview an update only when the user calls for a write.
- `files`: call `scan_scope { root, path: <each-explicit-file>, view: "files" }` for each file separately. Page `view: "evidence"` for relevant evidence.
- `feature`: scan its known path or start with bounded `search_evidence { root, path?, query: <feature-name> }` and follow matching paths and references.
- `project`: start with `scan_scope { root, view: "summary" }`. Page `view: "files"` for fingerprints and `view: "evidence"` as needed.

Use [workflow.md](references/workflow.md) for refresh, migration, and failure handling. Read [knowledge-model.md](references/knowledge-model.md) and [document-contract.md](references/document-contract.md) before generating records or documents. See [mcp-tools.md](references/mcp-tools.md) for tool inputs and outputs.

## Prepare, preview, and apply

1. Preserve stable IDs, human-authored content, and decision history. Use `query_history` for specific historical records and `analyze_redundancy` for merge recommendations.
2. Treat code, configuration, and tests as `observed` and `informational`. A clearly expressed user decision supplies semantic confirmation. If a proposed normative rule or conflict resolution still needs a decision, ask before rendering it in Normal. In Easy, defer unresolved semantics and keep evidence-supported observations descriptive. For a Normal maintenance merge, ask for a decision on each candidate whose disposition is still open.
3. For initialization or refresh, include the current project-local Skill template from `assets/project-design-context/SKILL.md` as full file content at `.agents/skills/project-design-context/SKILL.md` when it differs. Include it in the same transaction, including when the only update is the template. Report ownership or hash conflicts and leave the file as it is.
4. Call `preview_update` with the complete change set and final Schema 3.0 `pack` for any pack change. Preserve the exact validated candidate. For Normal, present the `approvalPreview` in plain language with changed decisions, rationale or effects when recorded, removed or replaced rules, scope, and any validation issues. Offer the full authenticated diff via `read_preview` on request.
5. Call `apply_update` with the exact unexpired changeset. In Normal its host form is the one write approval. In Easy proceed automatically after a valid, conflict-free preview. Validate after apply and query representative context when appropriate. Report the specific failure if preview, apply, or post-write validation fails.

Read the saved mode before maintenance and use the policy bound to the preview. Generate a fresh preview if the candidate or saved settings change, or the changeset expires. Host permissions, evidence, ownership, scope, expiry, and transaction validation apply in both modes. If MCP is unavailable, report the maintenance blocker. For read-only context, consult relevant mapped Markdown.
