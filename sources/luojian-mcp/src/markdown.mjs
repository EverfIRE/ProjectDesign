// Markdown arriving from an AI client can be double-escaped by the JSON
// boundary. In that case the page would display "\\n" instead of a line
// break. Normalize only Markdown fields at the write boundary. Other JSON
// values, titles and structured resource data must remain byte-for-byte as
// supplied.

const lineBreak = /(?:\r\n?|\n|\\r\\n|\\n|\\u000d\\u000a|\\u000a|\\u000d)/gu;
const escapedLineBreak = /^\\/u;
const fence = /^ {0,3}(`{3,}|~{3,})/u;

function fenceState(line, current) {
  const match = fence.exec(line);
  if (!match) return current;
  const marker = match[1];
  if (!current) return { character: marker[0], length: marker.length };
  return current.character === marker[0] && marker.length >= current.length ? undefined : current;
}

/**
 * Turn double-escaped line breaks into real Markdown line breaks.
 *
 * A payload with no real line breaks and several escaped ones is treated as a
 * serialized Markdown document. This also restores the structure of an
 * escaped fenced code block. For mixed content, escaped breaks in fenced code
 * remain literal unless they separate the closing fence from the preceding
 * line. This keeps code such as `"\\n"` intact while fixing prose.
 */
export function normalizeMarkdown(value) {
  if (typeof value !== "string") return value;
  const matches = [...value.matchAll(lineBreak)];
  const escapedCount = matches.filter((match) => escapedLineBreak.test(match[0])).length;
  if (!escapedCount) return value.replace(/\r\n?/gu, "\n");
  const serialized = !/[\r\n]/u.test(value) && escapedCount >= 2;
  const lines = [];
  const separators = [];
  let offset = 0;
  for (const match of matches) {
    lines.push(value.slice(offset, match.index));
    separators.push(match[0]);
    offset = match.index + match[0].length;
  }
  lines.push(value.slice(offset));

  let state;
  let output = "";
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    output += line;
    const nextState = fenceState(line, state);
    if (index === separators.length) break;
    const separator = separators[index];
    const escaped = escapedLineBreak.test(separator);
    const nextLine = lines[index + 1];
    const closesFence = state && fenceState(nextLine, state) !== state;
    const decode = !escaped || serialized || !state || closesFence;
    output += decode ? "\n" : separator;
    state = nextState;
  }
  return output.replace(/\r\n?/gu, "\n");
}

function normalizeBlocks(blocks) {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.map((block) => {
    if (!block || typeof block !== "object" || Array.isArray(block)) return block;
    if (block.type !== "markdown" || typeof block.content !== "string") return block;
    // Keeper has already read and fingerprinted these source bytes.
    if (process.env.LUOJIAN_KEEPER_PREPARED && block.id?.startsWith?.("lj_source_")) return block;
    return { ...block, content: normalizeMarkdown(block.content) };
  });
}

function normalizeStep(step) {
  if (!step || typeof step !== "object" || Array.isArray(step)) return step;
  const action = step.action;
  const args = step.args;
  if (typeof action !== "string" || !args || typeof args !== "object" || Array.isArray(args)) return step;
  let next = args;
  if (action === "project.batch" && Array.isArray(args.steps)) {
    next = { ...args, steps: args.steps.map(normalizeStep) };
  } else if (action === "page.create" && Array.isArray(args.blocks)) {
    next = { ...args, blocks: normalizeBlocks(args.blocks) };
  } else if (action === "block.add" && args.type === "markdown" && typeof args.content === "string") {
    next = { ...args, content: normalizeMarkdown(args.content) };
  } else if (action === "block.update" && args.patch && typeof args.patch === "object" &&
      !Array.isArray(args.patch) && typeof args.patch.content === "string") {
    next = { ...args, patch: { ...args.patch, content: normalizeMarkdown(args.patch.content) } };
  } else if (action === "import.markdown" && typeof args.source === "string") {
    next = { ...args, source: normalizeMarkdown(args.source) };
  }
  return next === args ? step : { ...step, args: next };
}

function normalizeOperation(operation) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) return operation;
  const kind = operation.kind;
  if (kind === "page:add" && operation.page && typeof operation.page === "object" && !Array.isArray(operation.page)) {
    return { ...operation, page: { ...operation.page, blocks: normalizeBlocks(operation.page.blocks) } };
  }
  if (kind === "block:add" && operation.block?.type === "markdown" && typeof operation.block.content === "string") {
    return { ...operation, block: { ...operation.block, content: normalizeMarkdown(operation.block.content) } };
  }
  if (kind === "block:update" && operation.patch && typeof operation.patch === "object" &&
      !Array.isArray(operation.patch) && typeof operation.patch.content === "string") {
    return { ...operation, patch: { ...operation.patch, content: normalizeMarkdown(operation.patch.content) } };
  }
  return operation;
}

/** Normalize Markdown carried by an inline or batched MCP edit. */
export function normalizeChange(change) {
  if (!change || typeof change !== "object" || Array.isArray(change)) return change;
  if (change.action) return normalizeStep(change);
  if (Array.isArray(change.ops)) return { ...change, ops: change.ops.map(normalizeOperation) };
  return change;
}
