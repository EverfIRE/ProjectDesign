import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";

export async function connect(t, env) {
  const client = new Client({ name: "luojian-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["dist/server.cjs"],
    cwd: path.resolve(import.meta.dirname, "../../../plugins/luojian-mcp"), env: { ...env, LUOJIAN_MCP_BROWSER: "manual" }
  });
  t.after(() => client.close());
  await client.connect(transport);
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  async function call(name, args, code) {
    const result = await raw(name, args);
    const text = result.content[0].text;
    assert.equal(Boolean(result.isError), Boolean(code), name + " " + (result.isError ? text.slice(0, 500) : "unexpected success"));
    const value = JSON.parse(text);
    if (code) assert.equal(value.code, code, name + " " + text.slice(0, 500));
    return value;
  }
  return { client, call, raw };
}
