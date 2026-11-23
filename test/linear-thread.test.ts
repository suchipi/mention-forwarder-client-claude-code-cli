import { strictEqual } from "node:assert/strict";
import { describe, it } from "node:test";
import { linearThreadKey } from "../src/linear-thread.ts";
import type { Mention } from "../src/mention.ts";

const mention: Mention = {
  id: "linear:Comment:comment-b:2026-11-23T18:45:41.634Z",
  platform: "linear",
  kind: "comment",
  url: "https://linear.app/acme/issue/ENG-1#comment-b",
  text: "@my-bot and run them against dev1",
  prompt: "and run them against dev1",
  author: "Lily Skye",
  title: "Remove document rejection",
  conversationKey: "linear:9f2c1e40",
  receivedAt: "2026-11-23T18:45:41.634Z",
  replyFile: "/tmp/reply.md",
};

/** A Linear comment payload, cut down to what places a comment in its thread. */
function payload(comment: Record<string, unknown>): unknown {
  return { action: "create", type: "Comment", data: { id: "comment-b", issueId: "issue-one", ...comment } };
}

function like(over: Partial<Mention>): Mention {
  return { ...mention, ...over };
}

describe("which Linear thread a comment is in", () => {
  it("reads a top-level comment as a thread of its own", () => {
    strictEqual(linearThreadKey(like({ raw: payload({}) })), "linear:9f2c1e40#thread:comment-b");
  });

  it("reads a threaded reply as the thread it was written in", () => {
    const reply = like({ raw: payload({ id: "comment-c", parentId: "comment-b" }) });
    strictEqual(linearThreadKey(reply), "linear:9f2c1e40#thread:comment-b");
  });

  it("keeps two threads on one ticket apart", () => {
    strictEqual(linearThreadKey(like({ raw: payload({ id: "comment-z" }) })), "linear:9f2c1e40#thread:comment-z");
  });

  it("says nothing when the payload never arrived", () => {
    strictEqual(linearThreadKey(mention), undefined);
  });

  it("says nothing rather than guessing when the payload is not the shape it expects", () => {
    for (const raw of [null, "a string", {}, { data: null }, { data: { id: 7 } }, { data: {} }]) {
      strictEqual(linearThreadKey(like({ raw })), undefined, JSON.stringify(raw));
    }
  });

  it("knows a comment that is not on Linear at all when it sees one", () => {
    strictEqual(linearThreadKey(like({ platform: "github", kind: "issue_comment", raw: payload({}) })), undefined);
  });
});
