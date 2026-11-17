import { ok, strictEqual } from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Logger } from "../src/logger.ts";
import { readsAsAnswer } from "../src/screen.ts";

const here = dirname(fileURLToPath(import.meta.url));
const stubPath = resolve(here, "stub-claude.mjs");
chmodSync(stubPath, 0o755);

const directories: string[] = [];

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "mfcc-screen-"));
  directories.push(path);
  return path;
}

after(() => {
  delete process.env["CLAUDE_STUB_SCREEN"];
  delete process.env["CLAUDE_STUB_SCREENED"];
  for (const path of directories) rmSync(path, { recursive: true, force: true });
});

/** The stub, and what every warning it provoked said, which is how a fail-open is told from a verdict. */
function reader(says: string): { read(text: string): Promise<boolean>; warnings: string[] } {
  process.env["CLAUDE_STUB_SCREEN"] = says;
  const warnings: string[] = [];
  const log: Logger = {
    debug: () => {},
    info: () => {},
    warn: (message) => warnings.push(message),
    error: () => {},
  };
  return { warnings, read: (text) => readsAsAnswer({ binary: stubPath, model: "stub", log }, text) };
}

describe("reading a block before the thread sees it", () => {
  it("posts the one it calls an answer", async () => {
    strictEqual(await reader("FINAL").read("I fixed it and pushed the branch."), true);
  });

  it("keeps back the one it calls the middle of the work", async () => {
    strictEqual(await reader("PROGRESS").read("Quiet window reached; app restarting."), false);
  });

  it("is given the block itself to read", async () => {
    const screened = join(directory(), "screened.txt");
    process.env["CLAUDE_STUB_SCREENED"] = screened;
    await reader("FINAL").read("the branch is lily/a-thing");
    delete process.env["CLAUDE_STUB_SCREENED"];
    ok(readFileSync(screened, "utf8").includes("the branch is lily/a-thing"));
  });

  it("posts the block when the read fails, since a lost answer costs more than a message too many", async () => {
    const reading = reader("fail");
    strictEqual(await reading.read("anything"), true);
    ok(reading.warnings.some((one) => one.includes("it failed")), reading.warnings.join("; "));
  });

  it("posts it when the read answers with something other than the word it was asked for", async () => {
    const reading = reader("I think it is probably final?");
    strictEqual(await reading.read("anything"), true);
    ok(reading.warnings.some((one) => one.includes("something other than")), reading.warnings.join("; "));
  });

  it("posts it when there is nothing to run the read with", async () => {
    const warnings: string[] = [];
    const log: Logger = { debug: () => {}, info: () => {}, warn: (message) => warnings.push(message), error: () => {} };
    const binary = join(directory(), "no-such-binary");
    strictEqual(await readsAsAnswer({ binary, model: "stub", log }, "anything"), true);
    ok(warnings.some((one) => one.includes("it could not run")), warnings.join("; "));
  });
});
