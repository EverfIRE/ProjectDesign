---
name: project-design-context
description: "Use when work touches a documented decision, public interface, persisted format, configuration contract, or cross-module dependency in a project with a Keeper knowledge pack."
metadata:
  managed-by: project-design-keeper
---
<!-- project-design-keeper:managed record-id="skill.project-design-context.workflow" content-hash="sha256:998e0203173d19e41d0b48c131a79693f22e35d2a589022ac181856f2c581c1e" -->
# Project Design Context

Handle local implementation, internal renames, and routine tests without calling Keeper when their behavior stays within the existing contract. Reassess if discovery reveals a relevant design boundary.

For public interfaces, persisted formats, configuration keys, cross-module contracts, or a documented decision that may constrain the task, find the affected paths/modules through minimal discovery. Use `query_context { root: <repo>, query: <task>, paths: [...], modules: [...], view: "brief" }` once the likely scope is known. Query also when the user asks for project design context. Use the full query or follow evidence locators only when you need more detail. When MCP is unavailable, consult the relevant mapped Markdown for read-only context.

Apply relevant current constraints and continue with the task. Treat stale and superseded items as historical; use `query_history` for a relevant ID if its history matters. Ask one focused question for a material conflict with a current, human-confirmed rule if the user has not already decided how to resolve it. Explain the existing rule and what would change.

After verification, sync a durable design change only when the user has explicitly decided it and the implementation has been verified. Ordinary implementation details end with the development task. For a qualifying change, follow `$distill-project-design` to record the decision, its effect, and its evidence in the same task. Normal uses one write approval for the previewed changeset. Easy previews, applies, and validates automatically. Keep an unapplied decision identifiable as pending when synchronization cannot finish.
<!-- /project-design-keeper:managed -->
