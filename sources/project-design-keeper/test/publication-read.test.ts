import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { lstatPublicationEntry } from "../src/security/publication-claim.js";

const temporary = join("cache", `.${randomUUID()}.tmp`);
const initialization = join("cache", `.claim-${randomUUID()}.tmp`);
const denied = Object.assign(new Error("sharing conflict"), { code: "EPERM" });

test.each([temporary, initialization])("re-reads %s on a transient Windows conflict and returns fresh metadata", async path => {
  const current = { dev: 1n, ino: 9n, nlink: 2n } as BigIntStats;
  const inspect = vi.fn().mockRejectedValueOnce(denied).mockResolvedValue(current);
  expect(await lstatPublicationEntry(path, "win32", inspect)).toBe(current);
  expect(inspect.mock.calls).toEqual([[path, { bigint: true }], [path, { bigint: true }]]);
});

test("requires a real ENOENT observation and never infers deletion from an access error", async () => {
  const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
  const inspect = vi.fn().mockRejectedValueOnce(denied).mockRejectedValue(missing);
  await expect(lstatPublicationEntry(initialization, "win32", inspect)).rejects.toBe(missing);
  expect(inspect).toHaveBeenCalledTimes(2);
});

test("propagates persistent Windows failures after at most three retries", async () => {
  const inspect = vi.fn().mockRejectedValue(denied);
  await expect(lstatPublicationEntry(temporary, "win32", inspect)).rejects.toBe(denied);
  expect(inspect).toHaveBeenCalledTimes(4);
});

test.each([
  [temporary, "linux", "EPERM"],
  [initialization, "darwin", "EPERM"],
  [temporary, "win32", "EACCES"],
  [temporary, "win32", "ENOENT"],
  ["changeset-hmac.key", "win32", "EPERM"],
  [".claim-unowned.tmp", "win32", "EPERM"]
] as const)("does not retry %s on %s for %s", async (name, platform, code) => {
  const failure = Object.assign(new Error(code), { code });
  const inspect = vi.fn().mockRejectedValue(failure);
  await expect(lstatPublicationEntry(name, platform, inspect)).rejects.toBe(failure);
  expect(inspect).toHaveBeenCalledTimes(1);
});
