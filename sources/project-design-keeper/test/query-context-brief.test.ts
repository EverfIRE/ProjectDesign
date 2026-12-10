import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createProjectDesignKeeper } from "../src/index.js";
import { queryContext } from "../src/scope/index.js";
import { createProjectFixture, removeProjectFixture, type ProjectFixture } from "./fixtures.js";

let project: ProjectFixture;
const manifestPath = "docs/project-design/manifest.json";

beforeEach(async () => {
  project = await createProjectFixture();
  project.repository = await realpath(project.repository);
});
afterEach(async () => { await removeProjectFixture(project); });

function hash(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}

async function write(path: string, text: string): Promise<void> {
  const file = join(project.repository, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
}

function rule(id: string, scope: string, statement: string, evidence: unknown[], extra: Record<string, unknown> = {}) {
  return { id, scope, statement, evidence, status: "observed", strength: "required", approval: "confirmed", ...extra };
}

async function manifest(records: ReturnType<typeof rule>[], files: Record<string, string>, schemaVersion?: string): Promise<void> {
  await write(manifestPath, JSON.stringify({
    schemaVersion,
    sourceRevision: { kind: "working-tree", files },
    records,
    documents: [
      { id: "keyboard", path: "docs/project-design/keyboard.md" },
      { id: "document.decisions", path: "docs/project-design/decisions.md" }
    ]
  }));
}

function observedReads() {
  const paths: string[] = [];
  return {
    paths,
    options: { scopeIo: { beforeRepositoryContentRead: async (path: string) => {
      paths.push(relative(project.repository, path).replaceAll("\\", "/"));
    } } }
  };
}

test("brief returns verified local and project requirements without opening unrelated evidence or managed documents", async () => {
  const controls = "Source/Input/Bindings.txt";
  const policy = "docs/policy.txt";
  const other = "Source/Input/Unrelated.txt";
  const inventory = "Source/Inventory/Other.txt";
  await Promise.all([
    write(controls, "Preserve saved controls.\nSupport remapping.\n"),
    write(policy, "Every shipped profile supplies defaults.\n"),
    write(other, "Unrelated observation within the same module.\n"),
    write(inventory, "Unrelated module evidence has drifted.\n"),
    write("docs/project-design/keyboard.md", "Keyboard details must be opened on demand.\n")
  ]);
  await manifest([
    rule("input.compatibility", "module:Game.Input", "Existing controls must remain compatible.", [{
      path: controls, startLine: 1, endLine: 2, role: "design", excerptHash: hash("Preserve saved controls.\nSupport remapping.")
    }]),
    rule("project.defaults", "project", "Every shipped profile supplies defaults.", [`${policy}:1`]),
    rule("input.observation", "module:Game.Input", "Internal enum ordering.", [`${other}:1`], { strength: "informational", approval: "not-required" }),
    rule("input.old-rumble", "module:Game.Input", "A retired vibration policy.", [`${other}:1`], { status: "superseded" }),
    rule("inventory.constraint", "module:Game.Inventory", "Unrelated keyboard statement.", [`${inventory}:1`], { paths: ["Source/Inventory"] }),
    rule("project.observation", "project", "Unrelated project observation.", [`${other}:1`], { strength: "informational", approval: "not-required" })
  ], {
    [controls]: hash("Preserve saved controls.\nSupport remapping.\n"),
    [policy]: hash("Every shipped profile supplies defaults.\n"),
    [other]: hash("Unrelated observation within the same module.\n"),
    [inventory]: hash("Different inventory content\n"),
    "Unused/Revision.txt": hash("Unused content\n")
  });
  const reads = observedReads();

  const result = await queryContext({
    root: project.repository, view: "brief", query: "Add keyboard shortcuts",
    paths: ["Source/Input"], modules: ["Game.Input"]
  }, reads.options);

  expect(result.records).toEqual([
    {
      id: "input.compatibility", statement: "Existing controls must remain compatible.", scope: "module:Game.Input",
      strength: "required", approval: "confirmed", evidence: [{ path: controls, line: 1, endLine: 2 }]
    },
    {
      id: "project.defaults", statement: "Every shipped profile supplies defaults.", scope: "project",
      strength: "required", approval: "confirmed", evidence: [{ path: policy, line: 1 }]
    }
  ]);
  expect(result.freshness).toEqual({ scope: "selected-record-evidence", status: "fresh", comparedFiles: 2 });
  expect(result).not.toHaveProperty("documents");
  expect(result).not.toHaveProperty("context");
  expect(result).not.toHaveProperty("withheld");
  expect(reads.paths.sort()).toEqual([controls, manifestPath, policy].sort());
});

test("brief withholds relevant stale, terminal, and unverified records without disclosing their statements", async () => {
  const changed = "Source/Input/Changed.txt";
  const badDigest = "Source/Input/WrongExcerpt.txt";
  const terminal = "Source/Input/Terminal.txt";
  const unprojected = "Source/Input/Unprojected.txt";
  await Promise.all([
    write(changed, "Changed text\n"), write(badDigest, "Current text\n"),
    write(terminal, "Terminal text\n"), write(unprojected, "Not bound to the revision\n")
  ]);
  await manifest([
    rule("input.changed", "path:Source/Input", "Changed rule", [`${changed}:1`]),
    rule("input.bad-excerpt", "path:Source/Input", "Wrong excerpt rule", [{
      path: badDigest, startLine: 1, role: "design", excerptHash: hash("Wrong excerpt")
    }]),
    rule("input.terminal", "path:Source/Input", "Terminal rule", [`${terminal}:1`], { lifecycle: { state: "terminal" } }),
    rule("input.unprojected", "path:Source/Input", "Unprojected rule", [`${unprojected}:1`]),
    rule("input.unsourced", "path:Source/Input", "Unsourced rule", [])
  ], { [changed]: hash("Earlier text\n"), [badDigest]: hash("Current text\n"), [terminal]: hash("Terminal text\n") });
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", paths: ["Source/Input"] }, reads.options);

  expect(result.records).toEqual([]);
  expect(result.freshness).toEqual({ scope: "selected-record-evidence", status: "stale", comparedFiles: 2 });
  expect(result.withheld).toMatchObject({
    counts: { stale: 2, terminal: 1, unverified: 2 },
    records: expect.arrayContaining([
      { id: "input.changed", reason: "stale", reasons: ["evidence-source-modified"] },
      { id: "input.bad-excerpt", reason: "stale", reasons: ["evidence-excerpt-mismatch"] },
      { id: "input.terminal", reason: "terminal", reasons: [] },
      { id: "input.unprojected", reason: "unverified", reasons: ["evidence-source-unrevisioned"] },
      { id: "input.unsourced", reason: "unverified", reasons: ["evidence-required"] }
    ])
  });
  expect(JSON.stringify(result)).not.toContain("Terminal rule");
  expect(reads.paths.sort()).toEqual([changed, badDigest, manifestPath].sort());
});

test("brief without a manifest or matching records avoids repository evidence discovery", async () => {
  const reads = observedReads();
  const input = { root: project.repository, view: "brief", paths: ["Source/Other"] };
  const expected = { records: [], freshness: { scope: "selected-record-evidence", status: "unknown", comparedFiles: 0 } };

  expect(await queryContext(input, reads.options)).toEqual({ ...expected, reason: "no-manifest" });
  expect(reads.paths).toEqual([]);

  await manifest([rule("other.rule", "path:Other", "Different module", ["Other/file.txt:1"])], {
    "Other/file.txt": hash("Different module\n")
  });
  expect(await queryContext(input, reads.options)).toEqual({ ...expected, reason: "no-match" });
  expect(reads.paths).toEqual([manifestPath]);
});

test("brief finds manifest records from a natural question without opening unrelated evidence", async () => {
  const path = "Source/Settings/Writer.txt";
  await write(path, "Writer profile source bytes.\n");
  await manifest([
    rule("settings.profile", "module:Settings", "Configuration writer loads a profile during startup.", [`${path}:1`], {
      strength: "informational", approval: "not-required"
    }),
    rule("game.observation", "module:Combat", "Armor absorbs fire damage.", ["Source/Combat/Armor.txt:1"])
  ], { [path]: hash("Writer profile source bytes.\n"), "Source/Combat/Armor.txt": hash("Unrelated source\n") });
  const reads = observedReads();

  const result = await queryContext({
    root: project.repository, view: "brief", query: "Does the config writer still support profiles?"
  }, reads.options);

  expect(result.records).toEqual([expect.objectContaining({ id: "settings.profile" })]);
  expect(reads.paths.sort()).toEqual([path, manifestPath].sort());
});

test("brief uses declared path scope for module lookup and does not apply rules from shared evidence alone", async () => {
  const requested = "Source/Game/Controls/State.txt";
  const evidence = "docs/input-contract.txt";
  await write(evidence, "Control mappings survive restarts.\n");
  await write(requested, "Shared dependency referenced by other modules.\n");
  await manifest([
    rule("input.persistence", "path:Source/Game/Controls", "Keep input settings across restarts.", [`${evidence}:1`]),
    rule("inventory.persistence", "path:Source/Inventory/Controls", "Inventory state reuses the shared dependency.", [`${requested}:1`]),
    rule("monitoring.event", "module:Monitoring", "Monitoring uses the same controls event.", [`${requested}:1`])
  ], { [evidence]: hash("Control mappings survive restarts.\n"), [requested]: hash("Shared dependency referenced by other modules.\n") });
  const reads = observedReads();

  for (const input of [{ modules: ["Game.Controls"] }, { paths: [requested], modules: ["Game.Controls"] }]) {
    const result = await queryContext({ root: project.repository, view: "brief", ...input }, reads.options);
    expect(result.records).toEqual([expect.objectContaining({ id: "input.persistence" })]);
  }
  expect(reads.paths.sort()).toEqual([evidence, evidence, manifestPath, manifestPath].sort());
});

test("brief uses referenced evidence for path-only lookup when the record has no declared path", async () => {
  const path = "Source/File0000.txt";
  await write(path, "Current source\n");
  await manifest([
    rule("performance.active", "module:Performance", "Keep frame timing stable.", [`${path}:1`]),
    rule("other.active", "module:Other", "Preserve another area's settings.", [`${path}:1`], { paths: ["Source/Other"] })
  ], { [path]: hash("Current source\n") });

  const result = await queryContext({ root: project.repository, view: "brief", paths: [path] });

  expect(result.records).toEqual([expect.objectContaining({ id: "performance.active" })]);
});

test("brief treats a migrated record's owning document separately from its source scope", async () => {
  const sourcePath = "Source/cache.ts";
  const documentPath = "docs/project-design/decisions.md";
  await write(sourcePath, "const cacheMode = 'safe';\n");
  await write(documentPath, "The owner document need not be opened.\n");
  await manifest([
    rule("cache.defaults", "module:cache", "Retain safe cache defaults.", [`${sourcePath}:1`], {
      path: documentPath, ownerDocument: "document.decisions"
    }),
    rule("cache.unrelated", "path:Source/Other", "Preserve another module's format.", [`${sourcePath}:1`], {
      path: documentPath, ownerDocument: "document.decisions", module: "cache"
    })
  ], { [sourcePath]: hash("const cacheMode = 'safe';\n"), [documentPath]: hash("The owner document need not be opened.\n") });
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", paths: [sourcePath], modules: ["cache"] }, reads.options);

  expect(result.records).toEqual([expect.objectContaining({ id: "cache.defaults" })]);
  expect(reads.paths.sort()).toEqual([sourcePath, manifestPath].sort());
});

test.runIf(process.platform === "win32")("brief compares case-aliased revision entries against the one file read", async () => {
  const path = "Source/Input/Rules.txt";
  const alias = "source/input/rules.txt";
  await write(path, "Current mappings\n");
  await manifest([
    rule("input.current", "module:Input", "Current mappings are stable.", [`${path}:1`]),
    rule("input.stale", "module:Input", "Earlier mappings are stable.", [`${alias}:1`])
  ], { [path]: hash("Current mappings\n"), [alias]: hash("Earlier mappings\n") });
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", modules: ["Input"] }, reads.options);

  expect(result.records).toEqual([expect.objectContaining({ id: "input.current" })]);
  expect(result.withheld).toMatchObject({ records: [{ id: "input.stale", reason: "stale", reasons: ["evidence-source-modified"] }] });
  expect(result.freshness).toMatchObject({ comparedFiles: 1 });
  expect(reads.paths.sort()).toEqual([path, manifestPath].sort());
});

test("brief withholds ambiguous, malformed, and oversized record metadata", async () => {
  const path = "Source/Input/Rules.txt";
  await write(path, "Current mappings\n");
  await manifest([
    rule("input.duplicate", "module:Input", "Retain local mappings.", [`${path}:1`]),
    rule("input.duplicate", "module:Other", "Drop local mappings.", [`${path}:1`]),
    rule("invalid id", "module:Input", "Keep local mappings.", [`${path}:1`]),
    rule("input.long-scope", `Scope ${"metadata ".repeat(600)}`, "Preserve scope.", [`${path}:1`], { module: "Input" })
  ], { [path]: hash("Current mappings\n") });
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", modules: ["Input"] }, reads.options);

  expect(result.records).toEqual([]);
  expect(result.withheld).toMatchObject({
    counts: { stale: 0, terminal: 0, unverified: 3 },
    records: expect.arrayContaining([
      { id: "input.duplicate", reason: "unverified", reasons: ["record-id-duplicate"] },
      { id: "unknown-record", reason: "unverified", reasons: ["record-metadata-invalid"] },
      { id: "input.long-scope", reason: "unverified", reasons: ["record-metadata-invalid"] }
    ])
  });
  expect(reads.paths).toEqual([manifestPath]);
});

test("brief rejects unknown or missing Schema 3 state before reading evidence", async () => {
  const path = "Source/Input/Rules.txt";
  await write(path, "Current mappings\n");
  const evidence = [{ path, startLine: 1, role: "implementation", excerptHash: hash("Current mappings") }];
  await manifest([
    rule("input.valid", "module:Input", "Stable mappings.", evidence, { lifecycle: { state: "active" } }),
    rule("input.status", "module:Input", "Status is unknown.", evidence, { status: "unknown", lifecycle: { state: "active" } }),
    rule("input.lifecycle", "module:Input", "Lifecycle is unknown.", evidence, { lifecycle: { state: "unknown" } }),
    rule("input.missing", "module:Input", "Lifecycle is missing.", evidence)
  ], { [path]: hash("Current mappings\n") }, "3.0");

  const result = await queryContext({ root: project.repository, view: "brief", modules: ["Input"] });

  expect(result.records).toEqual([expect.objectContaining({ id: "input.valid" })]);
  expect(result.withheld).toMatchObject({
    counts: { stale: 0, terminal: 0, unverified: 3 },
    records: expect.arrayContaining(["input.status", "input.lifecycle", "input.missing"].map((id) =>
      ({ id, reason: "unverified", reasons: ["record-metadata-invalid"] })))
  });
});

test("brief surfaces terminal history tied to an exact file even when task wording differs", async () => {
  const path = "Source/Input/Rules.txt";
  const other = "Source/Input/Extra.txt";
  await manifest([
    rule("input.retired", "module:Input", "Retired mappings policy.", [`${path}:1`], { status: "superseded" }),
    rule("input.other", "module:Input", "Retired mode selector.", [`${other}:1`], { status: "superseded" })
  ], {});
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", paths: [path], modules: ["Input"], query: "增加键位配置" }, reads.options);

  expect(result.records).toEqual([]);
  expect(result.withheld).toMatchObject({ records: [{ id: "input.retired", reason: "terminal", reasons: [] }] });
  expect(reads.paths).toEqual([manifestPath]);
});

test("brief crosses the MCP boundary with the same compact records and without evidence text", async () => {
  const path = "Source/Controls.txt";
  const evidence = "Raw source marker only.\n";
  await write(path, evidence);
  await manifest([rule("controls.rule", "module:Controls", "Committed mappings must be preserved.", [`${path}:1`])], {
    [path]: hash(evidence)
  });
  const server = await createProjectDesignKeeper().createMcpServer();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "keeper-brief-test", version: "1.0.0" });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({
      name: "query_context", arguments: { root: project.repository, view: "brief", modules: ["Controls"] }
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      records: [{
        id: "controls.rule", statement: "Committed mappings must be preserved.", scope: "module:Controls",
        approval: "confirmed", strength: "required", evidence: [{ path, line: 1 }]
      }],
      freshness: { scope: "selected-record-evidence", status: "fresh", comparedFiles: 1 }
    });
    expect(JSON.stringify(result)).not.toContain(evidence.trim());
  } finally {
    await client.close();
    await server.close();
  }
});

test("limiting brief locators keeps relevant withholding status", async () => {
  const path = "Source/Input/Rules.txt";
  await write(path, "Committed mappings\nCurrent rules\n");
  await manifest([
    rule("input.current", "Input", "Preserve local mappings.", [`${path}:1`, `${path}:2`]),
    rule("input.stale", "Input", "An earlier form of mappings.", [`${path}:3`]),
    rule("input.pending", "Input", "Proposed mappings.", [`${path}:1`], { status: "proposed", strength: "pending", approval: "pending" })
  ], { [path]: hash("Committed mappings\nCurrent rules\n") });

  const result = await queryContext({ root: project.repository, view: "brief", modules: ["Input"], maxEvidence: 1 });

  expect(result.records).toEqual([expect.objectContaining({ id: "input.current", evidence: [{ path, line: 1 }] })]);
  expect(result.withheld).toMatchObject({
    counts: { stale: 1, unverified: 1, terminal: 0 },
    records: expect.arrayContaining([
      { id: "input.stale", reason: "stale", reasons: ["evidence-line-invalid"] },
      { id: "input.pending", reason: "unverified", reasons: ["record-not-current"] }
    ])
  });
});

test("brief withholds an oversized statement without returning a partial requirement", async () => {
  const path = "Source/Input/Rules.txt";
  await write(path, "Controls policy\n");
  await manifest([
    rule("input.long", "module:Input", `Retain mappings ${"except in this case ".repeat(600)} when loading defaults.`, [`${path}:1`])
  ], { [path]: hash("Controls policy\n") });
  const reads = observedReads();

  const result = await queryContext({ root: project.repository, view: "brief", modules: ["Input"] }, reads.options);

  expect(result.records).toEqual([]);
  expect(result.withheld).toMatchObject({ records: [{ id: "input.long", reason: "unverified", reasons: ["record-statement-too-large"] }] });
  expect(reads.paths).toEqual([manifestPath]);
});

test("omitted view keeps legacy source-only record matching", async () => {
  const path = "Source/Controls.txt";
  await write(path, "unique-search-token\n");
  await manifest([rule("controls.rule", "module:Controls", "Overriding mappings.", [`${path}:1`])], {
    [path]: hash("unique-search-token\n")
  });

  const result = await queryContext({ root: project.repository, query: "unique-search-token" });

  expect(result.records).toEqual([expect.objectContaining({ record: expect.objectContaining({ id: "controls.rule" }) })]);
  expect(result.context).toMatchObject([{ text: "unique-search-token" }]);
});
