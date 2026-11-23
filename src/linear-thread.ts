import type { Mention } from "./mention.ts";

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * What a Linear comment's own thread is remembered as, or undefined when the
 * mention is not a Linear comment, or when nothing in it says which thread.
 *
 * Every comment on a Linear issue reaches this program under that issue's
 * `conversationKey`, and its url names the comment rather than the thread.
 * Linear threads comments one level deep, so a comment's thread is its parent
 * where it has one and itself where it does not, which is where
 * mention-forwarder posts the answer either way.
 *
 * `parentId` only exists in the webhook payload, which reaches a command only
 * when mention-forwarder's `includeRawPayload` is on. Without it a comment
 * cannot be placed in a thread at all, and this says so rather than guessing.
 */
export function linearThreadKey(mention: Mention): string | undefined {
  if (mention.platform !== "linear") return undefined;
  const comment = record(record(mention.raw)?.["data"]);
  if (comment === undefined) return undefined;
  const root = comment["parentId"];
  const own = comment["id"];
  const thread = typeof root === "string" ? root : typeof own === "string" ? own : undefined;
  if (thread === undefined) return undefined;
  return `${mention.conversationKey}#thread:${thread}`;
}
