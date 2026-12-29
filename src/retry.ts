/** When to ask again, and when to stop. Pure: the clock is an argument. */
import type { Answer } from "./answer.ts";
import type { Stop } from "./collect.ts";
import { err, ok, type Result } from "./result.ts";

export interface Policy {
  /** The most the brief allows. The server may use fewer. */
  readonly pageSize: number;
  /** Field names a person has looked at and said don't score. */
  readonly alsoKnown: readonly string[];
  /** Tries of one page. */
  readonly attempts: number;
  readonly firstWaitMs: number;
  readonly longestWaitMs: number;
  /** Asked to wait longer than this, the run stops and says so. */
  readonly longestRetryAfterMs: number;
  /** Between two pages that went well. */
  readonly pauseMs: number;
  /** The whole run. */
  readonly deadlineMs: number;
  /** Full reads before anything is believed. */
  readonly reads: number;
  /** Full reads before a difference is reported. */
  readonly mostReads: number;
  /** Reads begun again because their pages didn't add up. */
  readonly restarts: number;
}

export const DEFAULT_POLICY: Policy = {
  pageSize: 20,
  alsoKnown: [],
  // Waits of 1, 2, 4, 8, 16, 32 and 60 s: longer than a one-minute limit.
  attempts: 8,
  firstWaitMs: 1_000,
  longestWaitMs: 60_000,
  longestRetryAfterMs: 180_000,
  pauseMs: 300,
  deadlineMs: 30 * 60_000,
  reads: 4,
  mostReads: 8,
  restarts: 4,
};

/**
 * How long to wait before asking for the same page again, or why not to.
 * `attempt` counts the tries made so far, this one included.
 */
export function waitToRetry(
  answer: Exclude<Answer, { kind: "page" }>,
  attempt: number,
  elapsedMs: number,
  policy: Policy,
): Result<number, Stop> {
  const gaveUp = err<Stop>({ kind: "gave_up", answer });
  let wait = Math.min(
    policy.firstWaitMs * 2 ** (attempt - 1),
    policy.longestWaitMs,
  );
  switch (answer.kind) {
    case "refused":
      return gaveUp;
    case "no_reply":
      if (answer.why.kind === "our_side") return gaveUp;
      break;
    case "busy": {
      const asked = answer.retryAfterMs ?? 0;
      if (asked > policy.longestRetryAfterMs) {
        return err({ kind: "wait_too_long", ms: asked });
      }
      wait = Math.max(wait, asked);
      break;
    }
    case "trouble":
    case "unreadable":
    case "unknown_shape":
      break;
    default:
      answer satisfies never;
  }
  if (attempt >= policy.attempts) return gaveUp;
  return inTime(wait, elapsedMs, policy);
}

/** The wait, unless it would pass the deadline. */
export const inTime = (
  waitMs: number,
  elapsedMs: number,
  policy: Policy,
): Result<number, Stop> =>
  elapsedMs + waitMs > policy.deadlineMs
    ? err({ kind: "deadline" })
    : ok(waitMs);
