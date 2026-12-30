# ProjectDesign

ProjectDesign publishes independent Codex plugins for project documentation, physics simulation and authorized editing of Luojian server projects, along with standalone tools.

## Plugins

| Plugin | Purpose | Activate in a new task |
| --- | --- | --- |
| `project-design-keeper` | Distills repository evidence into validated design documentation and reusable project context. | `@project-design-keeper` |
| `physics-simulation-superpowers` | Develops, investigates, evaluates, and reproduces real-time physics simulations. | `@physics-simulation-superpowers` |
| [`luojian-mcp`](plugins/luojian-mcp/README.md) | Connects a local MCP client to 络简 server projects for editing, asset transfers, backups and access management. | `@luojian-mcp` |
| [`nextgame-materials`](plugins/nextgame-materials/README.md) | Maintains the NextGame UE5 material knowledge base and answers queries about functions, parent materials, ports and dependencies. | `@nextgame-materials` |

Physics Simulation Superpowers is Unreal Engine / Chaos first. Its physics tasks 17–23 concentrate on Unreal Engine; other engines remain concise unless their physics systems are unusually strong, such as Jolt, PhysX, Rapier, or Box2D.

## Standalone tools

[Forma 3D · 形览 1.9.1](othertools/Forma3DApp/README.md) previews 3D models on Windows x64 and macOS. Windows users can download the entire [`Forma3DApp`](othertools/Forma3DApp/) folder and run `App\Forma3D.exe`, or use the included installer. Build the native macOS package from the [development source](othertools/Forma3DSource/) with `./Build.sh` and install it with `./Install-mac.sh`. The [standalone tool publishing guide](othertools/AGENTS.md) is also available in the repository.

## Install from the Codex plugin marketplace

在公司内网，打开 Codex 桌面端「插件 → 添加 → 添加插件市场」，填写 `https://gitlab-cd.seasungame.com/qiupeng/aitoolset.git`，分支选 `main`。需要仓库读取权限。添加一次 AiToolSet 后可选择络简 MCP 与 Project Design Keeper。以下命令适用于 GitHub 上的 ProjectDesign 市场。

Add this repository's `project-design` marketplace at `main`, or upgrade the existing marketplace registration:

```powershell
codex plugin marketplace add EverfIRE/ProjectDesign --ref main
codex plugin marketplace upgrade project-design
```

Then complete the Codex UI steps:

1. Restart Codex so it reloads the marketplace.
2. Open the Plugins Directory and install any of `project-design-keeper`, `physics-simulation-superpowers` and `luojian-mcp`.
   `nextgame-materials` is also available in the same marketplace.
3. Create a new task after installation; the task that performed the installation does not hot-refresh newly installed plugins.
4. Activate the installed plugin in that new task with `@project-design-keeper`, `@physics-simulation-superpowers` or `@luojian-mcp`.
   Activate the material assistant with `@nextgame-materials`.

For Luojian, see the [CLI install and local configuration guide](plugins/luojian-mcp/README.md) before opening the new task. The same bundled server works with other stdio clients. Use `$edit-luojian-project` to inspect permissions, preview an edit, save and verify the result.

You can then invoke a plugin skill directly, for example `$distill-project-design`, `$unreal-chaos-physics`, `$surveying-real-time-physics-research`, or `$reproducing-simulation-papers`.

## Luojian MCP 1.2.6 and Keeper 1.6.4

Use `evaluate` with `boards/query` to read whiteboard elements, tags, frames and connections on supported Luojian servers. Install the pair from the same marketplace for Keeper to discover the new MCP build.

Read the current project writing standard before drafting. Check the proposed content against the standard before committing. Keeper verifies that the preview still uses the same rules. Use Node.js 22.13 or later for the pair. [Luojian MCP notes](docs/releases/luojian-mcp-1.2.5.md) · [Keeper notes](docs/releases/project-design-keeper-1.6.3.md)

## Luojian MCP 1.2.4 and Keeper 1.6.2

On servers that support Markdown resources, local Markdown references appear in the project library and open the same page as their links. Keeper uses the same resource links for Markdown evidence. Earlier servers continue to use source pages. [Luojian MCP release notes](docs/releases/luojian-mcp-1.2.4.md) · [Keeper release notes](docs/releases/project-design-keeper-1.6.2.md)

## Luojian MCP 1.2.3 and Keeper 1.6.1

The local MCP resolves references to documentation in the active checkout during Markdown page previews. Check `localReferences` before applying. Keeper links explicitly named text evidence before signing its knowledge notes and verifying the saved pages. [Supported sources and limits](plugins/luojian-mcp/README.md#本地说明文件).

## Luojian MCP 1.2.2 and Keeper 1.6.0

Keeper first checks for an existing weekly task table. A compatible project can bind without creating any pages or tables. New milestones reuse the project’s task key, link knowledge pages in both directions and update parent summaries in one batch. Keeper reads the result back before reporting success. A conflicting table reference leaves the milestone in the local queue. Inspect `development_context` for the affected page and retry after the project owner resolves the conflict. See the [project mapping and workflow guide](plugins/project-design-keeper/skills/distill-project-design/references/luojian-development.md) for optional overrides. Projects without a task schema retain the standard Keeper template.

Both plugins default to `https://127.0.0.1:3210`. Markdown page writes repair double-escaped line breaks at the MCP boundary, so text such as `\n` is not stored as visible characters. Literal escapes in normally formatted fenced code blocks remain unchanged. To switch an existing installation to the local server, open Keeper settings, choose the scope, select “使用本机络简” and save. Explicit server settings are preserved. Keeper enables its background workflow by default. Review the bundled hooks in Codex, then join the intended project as an editor. The server URL alone never selects a project. The first verified editor join can bind an unbound directory and create or reuse its development page and tracking table. Explicitly detached directories stay detached.

Ask “打开 Keeper 设置” to change the default connection, optional Luojian project ID, or background sync switch. Ask “只配置当前项目” or “仅配置本次会话” to start on a narrower scope. Session settings take priority over the Codex project, then your local defaults. Each connection keeps its own bindings and pending work. The Easy switch and local knowledge pack limits stay independent. See the [setup guide](plugins/luojian-mcp/README.md) for details.

## Luojian MCP 1.1.0 and Keeper 1.4.0

[Luojian MCP 1.1.0](docs/releases/luojian-mcp-1.1.0.md) adds `plan_page` for project-aware page placement and in-place Markdown updates. [Keeper 1.4.0](docs/releases/project-design-keeper-1.4.0.md) reuses existing feature pages and shared tracking tables across checkouts. Both plugins honor the project's structured AI write rules. Update both plugins together to use the new planning and duplicate checks.

[Keeper 1.3.0 中文使用指南](docs/releases/project-design-keeper-1.3.0.md) covers automatic binding and review rules. From Keeper 1.5.0 onward the separate background sync switch controls automatic binding. Existing directory bindings take priority.

See [Luojian browser authorization](docs/releases/luojian-mcp-1.0.4.md) to sign in to an HTTPS server that supports project grants. The browser authorization belongs to the local user and project. Use `logout_project` before switching accounts.

Review the three Keeper hooks in Codex. Easy mode records your own documented decisions, acceptance and corrections automatically. Sensitive content and changes to other contributors’ records still need review. Normal mode keeps the browser confirmation workflow. Luojian integration requires Node.js 22.13 or newer, preferably Node.js 24. Set `KEEPER_TEST_LUOJIAN_ROOT` to a local Luojian source checkout to include temporary HTTPS server and WPS fixture tests with Node.js 24.

## Keeper document settings

Ask Keeper “打开 Keeper 设置” to open its clickable local browser panel. The panel contains an **Easy 模式** switch and a **单次更新合计上限** input (1–64 MiB; default 8). Settings persist for the current user's Keeper installation across projects and upgrades. Save applies to the next operation without restarting.

For local knowledge packs, Easy skips Keeper's human confirmation prompts while preserving automatic validation, evidence, path, signature, expiry, concurrency and recovery checks. It has no independent single-file write cap; final file contents must fit the configured aggregate limit. Normal mode remains the default and retains its 2 MiB single-file cap. Large preview diffs are available in complete authenticated pages through `read_preview`. Changing settings requires a fresh preview. Host tool permissions are unaffected.

The panel runs on loopback only and expires after 15 minutes. Use the browser page opened by Keeper to edit; the returned tokenless URL is read-only in a different browser session. No tool saves settings on the model's behalf.

## Repository layout and maintenance boundary

| Path | Purpose |
| --- | --- |
| `.agents/plugins/marketplace.json` | The `project-design` marketplace catalog for all plugins. |
| `sources/project-design-keeper/` | Hand-maintained TypeScript source, tests, build scripts, and package metadata for Keeper. |
| `sources/physics-simulation-superpowers/` | Hand-maintained physics skills, research resources, tests, validators, and packaging source. |
| `sources/luojian-mcp/` | Luojian MCP source, tests and deterministic bundler. |
| `plugins/project-design-keeper/` | Deterministic, installable Keeper release tree. |
| `plugins/physics-simulation-superpowers/` | Deterministic, installable physics release tree. |
| `plugins/luojian-mcp/` | Installable Luojian MCP with bundled Node.js runtime dependencies. |
| `othertools/<Tool>Source/` | Standalone tool source, dependency locks and build scripts. |
| `othertools/<Tool>App/` | Ready-to-run standalone tool releases. |
| `test/distribution.test.mjs` | Repository-wide source/release, marketplace, artifact, and CI contracts. |

For plugin content, `sources/*` is the only hand-maintained source of release bytes. The `plugins/*` directories are deterministic installable outputs produced from their matching source trees and committed so the marketplace can install them. Do not hand-edit `plugins/*`; change the corresponding `sources/*` tree, regenerate the release, and verify byte parity.

Generated ZIP files and `SHA256SUMS.txt` are GitHub Release assets, not tracked repository files.

## Build and verify

Luojian MCP uses Node.js 22.13 or newer. Set `LUOJIAN_SOURCE` to a local 络简 source directory with dependencies installed to include isolated server integration tests. These tests create a temporary data directory and use a local identity fixture.

```powershell
cd sources/luojian-mcp
npm ci
npm run build
npm run verify
npm test
```

Project Design Keeper requires Node.js 20 or newer:

```powershell
cd sources/project-design-keeper
npm ci
npm run typecheck
npm run test:ci
npm run build
npm run smoke
npm run package:verify
```

Run the repository distribution contract from the repository root:

```powershell
node --test test/distribution.test.mjs
```

Run the physics suite from its source root with Python 3.11 or newer:

```powershell
cd sources/physics-simulation-superpowers
python -X utf8 -m unittest discover -s tests -p "test_*.py" -q
python -X utf8 -m unittest tests.test_repository_distribution -q
```

## Links

- [Repository](https://github.com/EverfIRE/ProjectDesign)
- [Issues](https://github.com/EverfIRE/ProjectDesign/issues)
- [Publisher](https://github.com/EverfIRE)
