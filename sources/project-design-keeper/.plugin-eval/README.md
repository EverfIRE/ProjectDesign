# Keeper on-demand model benchmark

Run these commands from `sources/project-design-keeper`.

```sh
npm run test:on-demand-benchmark
npm run benchmark:on-demand -- --plan
npm run benchmark:on-demand -- --run --codex-home <dedicated-auth-home> --interactive-normal
```

The live run needs Node.js 20 or later, Git with the `project-design-keeper-v1.1.1` tag, project dependencies installed with `npm ci`, and a Codex CLI that exposes the app-server protocol. Sign in with `codex login` after setting `CODEX_HOME` to a dedicated directory used only for this benchmark. The account's CLI model catalog must include `gpt-6.2-sol` and `gpt-6.2-astra` with `medium` reasoning. Use `--codex-binary` to select a specific executable. The benchmark uses ephemeral chats and never copies CLI credentials. Per-run Keeper caches hold the saved Normal or Easy policy and are outside the copied workspaces.

The standard matrix runs every task twice per model and per arm at concurrency 1. `--scenario <id>` and `--repetitions <n>` select a smaller trial. Each scenario uses identical code, evidence and knowledge documents across all arms. The maintenance scenarios start with a current retry-cap record so their only active drift concerns the session-timeout decision. The enabled arms expose the release or working-tree version of the global and project-local skill, plus its bundled MCP server. Provisioning uses explicit skill and MCP paths and measures model behavior rather than marketplace installation. The live run stages the exact tagged bundle and builds the prototype into the result directory.

With `--interactive-normal`, an operator may answer genuine chat questions and approve a real preview. The prototype offers one Accept action after the authenticated summary, with the complete diff available for optional review. The tagged baseline requires the complete diff and its digest suffix. An unattended run declines the form and records a pending review when the Normal write cannot proceed. Easy uses the same prompt as Normal and expects a successful preview, apply and validation with zero Keeper approval forms. Benchmark prompts never authorize a later preview in advance. A tool-result success claim alone cannot satisfy the filesystem checks.

The runner prints the location of `report.json` and preserves the case workspaces and app-server JSONL events there. Set `--result` to choose a new directory. The report includes per-case model, timing, token data from Codex, tool counts, observed Keeper form requests, host approval requests, structured model prompts, user replies and machine checks. Human wait time is recorded separately. Plain chat requests for approval are visible in the saved events and require reading the transcript. Counts and timing for an unrun case and provider token fields the protocol did not supply are `null`. Medians include only completed turns and show their sample counts. Exit status `2` means no model cases completed. The original five maintenance evaluations still live in `benchmark.json`.
