import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { ConversationSnapshot } from "../src/conversation.ts";
import { createLiveRegistry, type LiveConversation, startPublishing } from "../src/live.ts";
import type { Logger } from "../src/logger.ts";

const quiet: Logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

const directories: string[] = [];

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "mfcc-live-"));
  directories.push(path);
  return path;
}

after(() => {
  for (const path of directories) rmSync(path, { recursive: true, force: true });
});

function snapshot(over: Partial<ConversationSnapshot> = {}): ConversationSnapshot {
  return {
    conversationKey: "github:acme/widgets:7",
    cwd: "/tmp/checkout",
    sessionId: "11111111-2222-3333-4444-555555555555",
    model: "opus",
    effort: "high",
    state: "running",
    thread: {
      platform: "github",
      title: "A test issue",
      startedAt: undefined,
      asked: "please fix the flaky test",
      url: "https://example.com/issues/7#c1",
      author: "suchipi",
      receivedAt: "2026-08-22T00:00:00.000Z",
    },
    turn: { startedAt: "2026-08-22T00:00:01.000Z", url: "https://example.com/issues/7#c1", author: "suchipi", steers: [], running: undefined },
    parked: undefined,
    queued: [],
    mentions: 1,
    turns: 0,
    ...over,
  };
}

/** A pid that certainly belongs to nothing, because we watched it go. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  ok(child.pid !== undefined);
  return child.pid;
}

function write(dir: string, name: string, entry: Partial<LiveConversation>): void {
  writeFileSync(join(dir, name), JSON.stringify(entry));
}

describe("the live conversation registry", () => {
  it("publishes this process under its own pid, and lists it back", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot()]);

    deepStrictEqual(readdirSync(dir), [`${process.pid}.json`]);
    const listed = registry.list();
    strictEqual(listed.length, 1);
    strictEqual(listed[0]?.pid, process.pid);
    strictEqual(listed[0]?.conversationKey, "github:acme/widgets:7");
    strictEqual(listed[0]?.thread?.url, "https://example.com/issues/7#c1");
    ok(Date.parse(listed[0]?.updatedAt ?? "") > 0, "no updatedAt to spot an abandoned entry by");
  });

  it("writes a row for each conversation the process is running", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot(), snapshot({ conversationKey: "github:acme/widgets:7#review:100", turns: 3 })]);

    const listed = registry.list();
    strictEqual(listed.length, 2);
    deepStrictEqual(
      listed.map((one) => one.conversationKey),
      ["github:acme/widgets:7", "github:acme/widgets:7#review:100"],
    );
    strictEqual(listed[1]?.pid, process.pid);
  });

  it("takes away the rows of a process that is publishing fewer than it was", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot(), snapshot({ conversationKey: "github:acme/widgets:7#review:100" })]);
    registry.publish([snapshot()]);

    strictEqual(registry.list().length, 1);
  });

  it("leaves nothing behind when a process running several is removed", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot(), snapshot({ conversationKey: "github:acme/widgets:7#review:100" })]);
    registry.remove();

    deepStrictEqual(registry.list(), []);
    deepStrictEqual(readdirSync(dir), []);
  });

  it("overwrites its own entry rather than adding another", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot({ turns: 1 })]);
    registry.publish([snapshot({ turns: 2 })]);

    strictEqual(registry.list().length, 1);
    strictEqual(registry.list()[0]?.turns, 2);
  });

  it("leaves nothing behind when it is removed", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);

    registry.publish([snapshot()]);
    registry.remove();
    registry.remove();

    deepStrictEqual(registry.list(), []);
  });

  it("lists the conversations of other processes too, the one that last did something first", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    const now = Date.now();
    const elsewhere = (key: string, ago: number) => ({
      ...snapshot({ conversationKey: key }),
      // Its own pid, since only a live one is listed, under another process's name.
      pid: process.pid,
      startedAt: "2020-01-01T00:00:00.000Z",
      updatedAt: new Date(now).toISOString(),
      changedAt: new Date(now - ago).toISOString(),
    });
    write(dir, "999998.json", elsewhere("slack:C1:1", 60000));
    write(dir, "999999.json", elsewhere("slack:C1:2", 1000));
    registry.publish([snapshot()]);

    const keys = registry.list().map((one) => one.conversationKey);
    deepStrictEqual(keys, ["github:acme/widgets:7", "slack:C1:2", "slack:C1:1"]);
  });

  it("orders an entry written before it kept that moment by when it last published", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    const old = {
      ...snapshot({ conversationKey: "slack:C1:1" }),
      pid: process.pid,
      startedAt: "2020-01-01T00:00:00.000Z",
      updatedAt: new Date(Date.now() - 1000).toISOString(),
    };
    write(dir, "999999.json", old);
    registry.publish([snapshot()]);

    const keys = registry.list().map((one) => one.conversationKey);
    deepStrictEqual(keys, ["github:acme/widgets:7", "slack:C1:1"]);
  });

  it("moves the moment a row last changed only when something about it did", async () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    // These moments are kept to the millisecond, so a gap of one is enough to tell them apart.
    const gap = () => new Promise((resolve) => setTimeout(resolve, 2));

    registry.publish([snapshot({ turns: 1 })]);
    const first = registry.list()[0]?.changedAt ?? "";
    await gap();
    registry.publish([snapshot({ turns: 1 })]);
    const beat = registry.list()[0];
    await gap();
    registry.publish([snapshot({ turns: 2 })]);
    const changed = registry.list()[0]?.changedAt ?? "";

    ok(Date.parse(first) > 0, "nothing said when the row first changed");
    strictEqual(beat?.changedAt, first, "a heartbeat was taken for a change");
    ok(Date.parse(beat?.updatedAt ?? "") > Date.parse(first), "the heartbeat itself was not published");
    ok(Date.parse(changed) > Date.parse(first), "a change left the row looking untouched");
  });

  it("drops, and deletes, an entry whose process has gone", async () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    const pid = await deadPid();
    write(dir, `${pid}.json`, { ...snapshot(), pid, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

    deepStrictEqual(registry.list(), []);
    deepStrictEqual(readdirSync(dir), []);
  });

  it("drops an entry that stopped publishing, even though its pid is in use", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    const old = new Date(Date.now() - 600000).toISOString();
    write(dir, "12345.json", { ...snapshot(), pid: process.pid, startedAt: old, updatedAt: old });

    deepStrictEqual(registry.list(), []);
  });

  it("ignores a file it cannot read rather than losing the whole list", () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    writeFileSync(join(dir, "half-written.json"), "{\"pid\":");
    writeFileSync(join(dir, "notes.txt"), "not mine");
    registry.publish([snapshot()]);

    strictEqual(registry.list().length, 1);
    ok(readdirSync(dir).includes("half-written.json"), "a file it could not read was deleted");
  });

  it("is empty, and quiet, before anything has published", () => {
    deepStrictEqual(createLiveRegistry(join(directory(), "not-there"), quiet).list(), []);
  });

  it("writes the entry aside and renames it, so a reader cannot catch it half done", () => {
    const dir = directory();
    createLiveRegistry(dir, quiet).publish([snapshot()]);
    const raw = readFileSync(join(dir, `${process.pid}.json`), "utf8");
    ok(raw.endsWith("\n"), "the published entry was truncated");
    strictEqual((JSON.parse(raw) as LiveConversation).state, "running");
  });
});

describe("publishing what this process is doing", () => {
  it("publishes at once, and again when the conversation has moved on", async () => {
    const dir = directory();
    const registry = createLiveRegistry(dir, quiet);
    let now = snapshot({ state: "running", turns: 0 });
    const publisher = startPublishing(registry, () => [now]);

    try {
      strictEqual(registry.list()[0]?.turns, 0);
      now = snapshot({ state: "idle", turn: undefined, turns: 1 });

      const deadline = Date.now() + 5000;
      for (;;) {
        if (registry.list()[0]?.turns === 1) break;
        ok(Date.now() < deadline, "the changed snapshot was never published");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      strictEqual(registry.list()[0]?.state, "idle");
    } finally {
      publisher.stop();
    }
  });
});
