import { homedir } from "node:os";
import { join } from "node:path";
import { resolveProfile, type ProfileContext } from "../../../luojian-mcp/src/profiles.mjs";
import { developmentStore, hash } from "./state.js";
import { withLuojian } from "./transport.js";
import type { Mode } from "./service.js";

// The same selection drives hooks, the Keeper tools and the child MCP.
// Only a separate target gets a new queue. A hook-only override pauses the
// existing one, including records waiting for review.
export async function developmentProfile(context: ProfileContext, settings: () => Promise<Mode>) {
  const { namespace, view, identity } = await resolveProfile(context);
  const store = developmentStore(namespace
    ? join(homedir(), ".config", "project-design-keeper", "development", namespace)
    : undefined);
  const check = async () => {
    const current = await resolveProfile(context);
    if (current.view.revision !== view.revision || current.identity !== identity)
      throw Error("络简配置已变化，请重新检查目标。");
  };
  const readMode = async () => {
    await check();
    const mode = await settings();
    return { ...mode, hookEnabled: view.effective.hookEnabled, revision: hash([mode.revision, view.revision]) };
  };
  const online: typeof withLuojian = async (id, expected, run) => {
    await check();
    if (view.effective.projectId && view.effective.projectId !== id)
      throw Error("目标工程与当前络简配置不符。");
    return withLuojian(id, expected, run, {
      ...context, identity, revision: view.revision, scoped: !!namespace, check
    });
  };
  return { store, readMode, online, view };
}
