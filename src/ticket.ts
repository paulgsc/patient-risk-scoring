/** The right to submit: `Report` -> `Ticket` -> `Confirmed` -> `Outcome`. */
import { createHash } from "node:crypto";
import { parseJson, showNoReply, textOf, type Sent } from "./answer.ts";
import type { Source } from "./collect.ts";
import { isObject } from "./record.ts";
import type { Report } from "./report.ts";
import { err, ok, type Result } from "./result.ts";

declare const ticketed: unique symbol;
declare const confirmed: unique symbol;

/** What would be sent, and a short digest of it, its source and its time. */
export interface Ticket {
  readonly source: Source;
  readonly body: string;
  readonly digest: string;
  readonly [ticketed]: true;
}

/** A ticket whose digest a person typed, for the place its data came from. */
export interface Confirmed {
  readonly source: Source;
  readonly body: string;
  readonly [confirmed]: true;
}

export type NotConfirmed = "wrong_place" | "wrong_digest";

export type Outcome =
  /** It said success, in JSON. */
  | { readonly kind: "accepted"; readonly body: string }
  /** It said no. */
  | { readonly kind: "refused"; readonly status: number; readonly body: string }
  /** It may have counted. Look before sending anything again. */
  | { readonly kind: "unknown"; readonly why: string; readonly body: string };

export function makeTicket({ lists, source, startedUnix }: Report): Ticket {
  const body = JSON.stringify(lists);
  const place = source === "live" ? "Live" : "Mock";
  const digest = createHash("sha256")
    .update(`${place} ${startedUnix} ${body}`)
    .digest("hex")
    .slice(0, 8);
  return { source, body, digest } as Ticket;
}

export function confirm(
  { source, body, digest }: Ticket,
  to: Source,
  typed: string,
): Result<Confirmed, NotConfirmed> {
  if (source !== to) return err("wrong_place");
  if (digest !== typed.trim()) return err("wrong_digest");
  return ok({ source, body } as Confirmed);
}

/**
 * Accepted needs a 2xx and `"success": true`. A plain no is a 3xx or 4xx.
 * Everything else may have counted, a 500 and a timeout included.
 */
export function outcomeOf(sent: Sent): Outcome {
  if (!sent.ok)
    return { kind: "unknown", why: showNoReply(sent.error), body: "" };
  const { status } = sent.value;
  const body = textOf(sent.value.body);
  if (status >= 200 && status < 300) {
    const json = parseJson(sent.value.body);
    return isObject(json) && json["success"] === true
      ? { kind: "accepted", body }
      : {
          kind: "unknown",
          why: `a ${status} that doesn't say success`,
          body,
        };
  }
  return status === 408 || status === 425 || status >= 500
    ? { kind: "unknown", why: `a ${status}`, body }
    : { kind: "refused", status, body };
}

export function showNotConfirmed(why: NotConfirmed): string {
  switch (why) {
    case "wrong_place":
      return "mock data can't go to the live API, nor live data to the mock";
    case "wrong_digest":
      return "the digest typed is not this report's";
  }
}

export function showOutcome(outcome: Outcome): string {
  const whole = `The whole reply:\n${outcome.body}`;
  switch (outcome.kind) {
    case "accepted":
      return `Accepted. ${whole}`;
    case "refused":
      return `Refused (${outcome.status}). ${whole}`;
    case "unknown":
      return `Not known: ${outcome.why}. It may have used an attempt. ${whole}`;
  }
}
