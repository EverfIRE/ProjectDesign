import { build } from "esbuild";
import { resolve } from "node:path";

// The MCP stdio client bundles cross-spawn. Its CommonJS code needs Node's
// built-in modules even when the relocated Keeper bundle runs as ESM.
const root = resolve(import.meta.dirname, "..");
await build({
  absWorkingDir: root,
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  banner: { js: "import { createRequire as __keeperRequire } from 'node:module'; const require = __keeperRequire(import.meta.url);" },
  outfile: process.argv[2] ? resolve(process.argv[2]) : resolve(root, "dist/index.js")
});
