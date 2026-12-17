import { build } from "esbuild";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

const source = path.resolve(import.meta.dirname, "..");
const release = path.resolve(source, "../../plugins/luojian-mcp");
const check = process.argv.includes("--check");
const bundle = await build({
  absWorkingDir: source, entryPoints: ["src/index.mjs"], bundle: true, platform: "node",
  target: "node22", format: "cjs", write: false, minify: true, metafile: true, legalComments: "inline"
});
const packages = new Set();
for (const input of Object.keys(bundle.metafile.inputs)) {
  const dependency = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/);
  if (dependency) packages.add(dependency[1]);
}
const notices = [];
for (const name of [...packages].sort()) {
  const root = path.join(source, "node_modules", name);
  const info = JSON.parse(await readFile(path.join(root, "package.json")));
  const text = await readFile(path.join(root, "LICENSE"), "utf8");
  notices.push(name + " " + info.version + "\n\n" + text.trim().replaceAll("\r\n", "\n"));
}
const files = new Map([
  ["dist/server-ca.mjs", await readFile(path.join(source, "src/server-ca.mjs"))],
  ["dist/server.cjs", Buffer.from(bundle.outputFiles[0].contents)],
  ["THIRD_PARTY_LICENSES.txt", Buffer.from(notices.join("\n\n") + "\n")]
]);
for (const name of [".codex-plugin/plugin.json", ".mcp.json", "README.md",
  "skills/edit-luojian-project/SKILL.md", "skills/edit-luojian-project/agents/openai.yaml"]) {
  files.set(name, await readFile(path.join(source, name)));
}

async function inspect(dir, prefix = "") {
  assert.ok((await lstat(dir)).isDirectory());
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const name = prefix + item.name;
    if (item.isDirectory()) await inspect(path.join(dir, item.name), name + "/");
    else assert.ok(item.isFile() && files.has(name), "Unexpected release entry " + name);
  }
}
if (!check) await mkdir(release, { recursive: true });
await inspect(release);
for (const [name, bytes] of files) {
  const target = path.join(release, name);
  if (!check) {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  assert.ok(bytes.equals(await readFile(target)), "Rebuild Luojian MCP for " + name);
}
console.log("Luojian distribution verified (" + files.size + " files).");
