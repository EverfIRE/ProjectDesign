# MCP Tool Contract

Use these tools. Pass a repository root/path and repository-relative evidence paths; never invent absolute paths for pack records.

| Tool | Role | Essential result |
| --- | --- | --- |
| `scan_scope` | Read a bounded scope | Bounded summary or cursor-paged files/evidence for one immutable snapshot |
| `search_evidence` | Search the scanned repository | Matching repository-relative paths, one-based lines, text; optional domain/status filters |
| `detect_drift` | Compare source with a prior snapshot/manifest | Summary counts and invalidated IDs; optional cursor-paged details |
| `query_context` | Load current task/path/module context | `view: "brief"` returns concise verified conclusions and evidence locations for the selected scope. Omit `view` for the full response. |
| `query_history` | Inspect non-current knowledge | Stale active, terminal, two retained archive generations, and opt-in tombstones |
| `analyze_redundancy` | Recall possible semantic overlap | Snapshot-bound 30-minute candidates and recommended survivors for explicit decisions |
| `preview_update` | Validate and stage proposed managed changes in Keeper cache | `approvalPreview`, diff, conflicts, `changesetId`, creation/expiry time; no project write |
| `apply_update` | Commit one confirmed changeset | Applied paths and recovery snapshot metadata, or a stale/conflict error |
| `validate_pack` | Check schema and repository-backed integrity | Valid flag, errors, and warnings for links, IDs, records, evidence, ownership |
| `get_settings` | Read saved policy | Easy mode, aggregate limit in MiB, settings revision |
| `open_settings` | Open clickable settings when requested | Local browser panel; save credentials are not returned to the model |
| `read_preview` | Page an authenticated full diff | Diff text, digest, `nextCursor`, `complete`, total bytes |

Easy skips Keeper human prompts while retaining automatic checks and host permissions. Settings are installation-wide for the current user; missing settings mean Normal and 8 MiB. Aggregate counts each final file's UTF-8 bytes once and counts deletes as zero. Normal also limits each file to 2 MiB. `preview_update` binds the saved policy revision. Re-preview after a settings change. For full diff details, call `read_preview { root, changesetId, cursor: nextCursor }` and continue until `complete` is true.

## Read sequence

Follow the main skill's scope mapping. Use bounded pages and keep cursors with their original snapshot, scope, view, and filters. Use `detect_drift` before refresh. For an applicable task, call `query_context { root: <repo>, query: <task>, paths: [...], modules: [...], view: "brief" }` with the relevant paths/modules. Brief reports the freshness of evidence it checked for those records. Use `query_history` on specific withheld IDs when their history matters. If `moreRecords` is true and additional constraints matter, narrow the paths or modules, raise the read limit, or use the full query. Use `analyze_redundancy` for candidate recall and confirm unresolved merge choices in Normal.

`validate_pack` receives the candidate canonical pack plus repository root. Resolve every diagnostic before presenting a pack as valid; report warnings that represent genuine uncertainty.

## Preview and apply

`preview_update` accepts only writes under `docs/project-design/` and `.agents/skills/project-design-context/`. Any project-design change includes the exact final Schema 3.0 `pack`. Managed-block deletion supports physical archive moves. Archive JSONL is restricted to the archive directory and validated with its manifest metadata. Redundancy decisions must reference the unexpired snapshot-bound analysis. Preview validates the complete overlay before storing an external changeset.

A changeset expires exactly 30 minutes after creation. Present its summary and any conflicts. For a conflict-free preview, invoke `apply_update` by `changesetId`. Apply rejects expired, missing, tampered, or stale changesets and target/source/manifest drift. Create a new preview if the candidate changes or becomes stale.

In Normal, the host form displays a compact summary from the authenticated candidate and asks for one write approval. Long lists are shortened for display, and the full diff is available on request. The form binds approval to the complete changeset. Easy applies without a human form after the same preview validation.

Apply writes atomically and retains bounded recovery snapshots, but recovery does not replace confirmation or concurrency checks.

## Degraded mode

If the MCP server is unavailable:

- when project context is relevant, use the mapped Markdown links in `docs/project-design/index.md`;
- initialization, refresh, validation-for-write, preview, apply, and maintenance stop explicitly;
- do not recreate transaction behavior with direct file writes.
