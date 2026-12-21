import { createHash } from "node:crypto";
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { profileDirectory } from "./profiles.mjs";
import { grantRoot } from "./grants.mjs";
import { Problem } from "./config.mjs";

// Only plain filenames inside an explicitly configured exchange directory.
// No relative directories, NTFS alternate data streams or overwrite mode.
async function location(config, name) {
  if (!config.fileRoot) throw new Problem("FILES_DISABLED", "Set fileRoot to a dedicated exchange directory.");
  if (!name || /[\\/:*?"<>|\x00-\x1f]|^[. ]|[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
    throw new Problem("INVALID_FILE", "Use a plain filename inside fileRoot.");
  }
  const root = await realpath(config.fileRoot);
  const authorizationDir = await realpath(grantRoot).catch(() => grantRoot);
  if (path.relative(root, authorizationDir) === "" || path.relative(root, profileDirectory()) === "") {
    throw new Problem("INVALID_FILE_ROOT", "Keep grants outside fileRoot.");
  }
  for (const privateFile of [config.configFile, config.caFile].filter(Boolean)) {
    const resolved = await realpath(privateFile).catch(() => path.resolve(privateFile));
    if (path.relative(root, path.dirname(resolved)) === "") {
      throw new Problem("INVALID_FILE_ROOT", "Keep configuration and certificates outside fileRoot.");
    }
  }
  return path.join(root, name);
}

async function* inputs(config, name) {
  const filename = await location(config, name);
  const before = await lstat(filename, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) throw new Problem("INVALID_FILE", "Use a regular file without links.");
  const handle = await open(filename, "r");
  try {
    const stat = await handle.stat({ bigint: true });
    if (stat.ino !== before.ino || stat.dev !== before.dev || stat.nlink !== 1n) {
      throw new Problem("FILE_CHANGED", "Input file changed.");
    }
    const stream = () => handle.createReadStream({ start: 0, autoClose: false });
    yield {
      size: Number(stat.size), stream,
      async digest() {
        const hash = createHash("sha256");
        for await (const chunk of stream()) hash.update(chunk);
        return hash.digest("hex");
      },
      async json() {
        if (stat.size > 8 * 1024 * 1024) throw new Problem("TOO_LARGE", "JSON input exceeds 8 MiB.");
        try { return JSON.parse((await handle.readFile("utf8")).replace(/^\uFEFF/, "")); }
        catch { throw new Problem("INVALID_JSON", "Check the UTF-8 JSON file."); }
      }
    };
  } finally {
    await handle.close();
  }
}

export async function withInput(config, name, callback) {
  for await (const input of inputs(config, name)) return await callback(input);
}

export async function* fileChunks(config, name, expectedSize) {
  for await (const input of inputs(config, name)) {
    if (input.size !== expectedSize) throw new Problem("FILE_CHANGED", "Attachment size changed.");
    yield* input.stream();
  }
}

export async function saveFile(config, name, request, metadata) {
  // The default download folder never becomes an upload source.
  if (!config.fileRoot && config.downloadRoot) {
    await mkdir(config.downloadRoot, {recursive:true,mode:0o700});
    if (!(await lstat(config.downloadRoot)).isDirectory()) throw new Problem("INVALID_FILE_ROOT", "Invalid download directory.");
  }
  const filename = await location({...config, fileRoot:config.fileRoot ?? config.downloadRoot}, name);
  const handle = await open(filename, "wx", 0o600);
  let complete = false;
  try {
    const response = await request();
    const meta = metadata ? await metadata(response) : { revision: response.headers.get("x-wenshu-revision") ?? undefined };
    const hash = createHash("sha256");
    let size = 0;
    const meter = new Transform({
      transform(chunk, _, done) { size += chunk.length; hash.update(chunk); done(null, chunk); }
    });
    await pipeline(response.body, meter, handle.createWriteStream());
    complete = true;
    return { file: name, path:filename, size, sha256: hash.digest("hex"), contentType: response.headers.get("content-type"), ...meta };
  } finally {
    await handle.close();
    if (!complete) await unlink(filename).catch(() => {});
  }
}
