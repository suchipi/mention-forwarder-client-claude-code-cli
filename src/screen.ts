/**
 * Whether a block the agent wrote is its answer to the thread, or a note it
 * wrote on the way there.
 *
 * `--progress final` already keeps back everything but the prose that ends a
 * prompt, and a prompt ends every time the agent stops to wait on something, so
 * a thread still gets told the app is restarting and the run is queued. Nothing
 * in the event stream tells those apart from an answer, because to the CLI they
 * are the same thing: the last words before the model stopped. The words
 * themselves are the only difference there is, so a cheap model reads them.
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import type { Logger } from "./logger.ts";

export const SCREEN_OFF = "off";
export const DEFAULT_SCREEN_MODEL = "haiku";

/** How long one read has before the block it is holding up goes to the thread unread. */
const TIMEOUT_MS = 20000;

export type ScreenOptions = {
  /** The same `claude` the thread runs on, which this runs one-shot. */
  binary: string;
  model: string;
  log: Logger;
};

const SYSTEM_PROMPT = "You sort messages into one of two kinds. Answer with one word and nothing else.";

function promptFor(text: string): string {
  return `An agent working on a task wrote the message below, and it is about to be posted to the thread that asked for the work. Go by the message and nothing else, and say which of the two it is:

FINAL - the thread needs to read it: it answers what was asked, reports what was done or found, or puts a question or a choice to the people there.
PROGRESS - a note on the way there that the thread does not need: what the agent is doing now, what it is about to do next, or that it is still working and will have more to say later.

A message that asks the people in the thread anything is FINAL however much work is left, because nobody can answer what they were never shown.

Answer with exactly one word, FINAL or PROGRESS, and nothing else.

<message>
${text}
</message>`;
}

/**
 * A one-shot `claude` with everything that makes a session expensive left out:
 * no tools, no customizations, no session written to disk, and a system prompt
 * of our own in place of the default one, which is most of the tokens.
 */
function argsFor(model: string, text: string): string[] {
  return [
    "--print",
    "--output-format",
    "json",
    "--model",
    model,
    "--effort",
    "low",
    "--safe-mode",
    "--no-session-persistence",
    // Nothing here is meant to act, and a call that stopped to ask would hang.
    "--tools",
    "",
    "--permission-prompts",
    "none",
    "--system-prompt",
    SYSTEM_PROMPT,
    promptFor(text),
  ];
}

/** The one word it was asked for, out of the JSON `--output-format json` prints. */
function verdictIn(stdout: string): boolean | undefined {
  let result: unknown;
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    result = (parsed as Record<string, unknown>)["result"];
  } catch {
    return undefined;
  }
  if (typeof result !== "string") return undefined;
  const word = result.trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (word === "FINAL") return true;
  if (word === "PROGRESS") return false;
  return undefined;
}

/**
 * Reads one block and says whether the thread should see it.
 *
 * Anything that goes wrong answers yes. An answer nobody ever reads costs the
 * thread more than a message too many, which is the thing this is here to
 * reduce and not to risk the work over.
 */
export function readsAsAnswer({ binary, model, log }: ScreenOptions, text: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;

    function letItThrough(why: string, fields: Record<string, unknown> = {}): void {
      if (settled) return;
      settled = true;
      log.warn(`posting a block unread: ${why}`, fields);
      resolve(true);
    }

    const child = spawn(binary, argsFor(model, text), {
      // Run nowhere in particular: a CLAUDE.md in the directory the thread works
      // in would be read into a call that is only ever shown one message.
      cwd: tmpdir(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      letItThrough("it took too long", { afterMs: TIMEOUT_MS });
    }, TIMEOUT_MS);
    timer.unref();

    let out = "";
    let errors = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));

    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      letItThrough("it could not run", { binary, error: error.message });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      if (code !== 0) {
        letItThrough("it failed", { code, stderr: errors.trim().slice(0, 300) });
        return;
      }
      const verdict = verdictIn(out);
      if (verdict === undefined) {
        letItThrough("it answered with something other than the word it was asked for", {
          answer: out.trim().slice(0, 200),
        });
        return;
      }
      settled = true;
      resolve(verdict);
    });
  });
}
