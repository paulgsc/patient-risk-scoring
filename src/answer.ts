/**
 * What came back for one page, as one closed type: every way a request can end
 * is a case here.
 */
import {
  isObject,
  readRecord,
  unknownShape,
  type PatientRecord,
  type UnknownShape,
} from "./record.ts";
import { ok, type Result } from "./result.ts";

/** The reply as it arrived, before anyone reads it. */
export interface RawReply {
  readonly status: number;
  readonly retryAfter: string | null;
  /** When it arrived, in Unix seconds: `Retry-After` can be a date. */
  readonly atUnix: number;
  readonly body: Uint8Array;
}

/** No whole reply. */
export type NoReply =
  | { readonly kind: "timeout" }
  | { readonly kind: "no_connection"; readonly detail: string }
  /** It began with this status and the body never finished. */
  | { readonly kind: "cut_off"; readonly detail: number }
  /** The body passed our size limit. */
  | { readonly kind: "too_big"; readonly detail: number }
  /** Ours: the reply could not be saved, or a saved one is gone. */
  | { readonly kind: "our_side"; readonly detail: string };

export type Sent = Result<RawReply, NoReply>;

/** One page in the shape we know. Whether the pages add up is `collect`'s. */
export interface Page {
  readonly page: number;
  readonly total: number;
  readonly totalPages: number;
  readonly hasNext: boolean;
  readonly records: readonly PatientRecord[];
}

export type Answer =
  | { readonly kind: "page"; readonly page: Page }
  /** 429, or a 503 that says when to come back. */
  | {
      readonly kind: "busy";
      readonly status: number;
      readonly retryAfterMs: number | null;
    }
  /** A failure of theirs that may pass: 408, 425, 5xx. */
  | { readonly kind: "trouble"; readonly status: number }
  /** A no that asking again won't change: other 4xx, and redirects. */
  | { readonly kind: "refused"; readonly status: number; readonly body: string }
  /** A success whose body isn't JSON. */
  | {
      readonly kind: "unreadable";
      readonly status: number;
      readonly body: string;
    }
  /** JSON, in a form we don't know. That includes an error inside a 200. */
  | { readonly kind: "unknown_shape"; readonly shape: UnknownShape }
  | { readonly kind: "no_reply"; readonly why: NoReply };

export const textOf = (body: Uint8Array) => new TextDecoder().decode(body);

/** The start of a body, for a person. The whole of it is on disk. */
const excerpt = (text: string) => text.slice(0, 300);

/** `undefined` when it isn't JSON, which no JSON text gives. */
export function parseJson(body: Uint8Array): unknown {
  try {
    const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    return JSON.parse(strict.decode(body)) as unknown;
  } catch {
    return undefined;
  }
}

/** `alsoKnown`: field names a person has said don't score. */
export function readAnswer(sent: Sent, alsoKnown: readonly string[]): Answer {
  if (!sent.ok) return { kind: "no_reply", why: sent.error };
  const { status, body } = sent.value;
  const json = parseJson(body);
  if (status >= 200 && status < 300) {
    if (json === undefined) {
      return { kind: "unreadable", status, body: excerpt(textOf(body)) };
    }
    const page = readPage(json, alsoKnown);
    return page.ok
      ? { kind: "page", page: page.value }
      : { kind: "unknown_shape", shape: page.error };
  }
  const retryAfterMs = askedWait(sent.value, json);
  if (status === 429 || (status === 503 && retryAfterMs !== null)) {
    return { kind: "busy", status, retryAfterMs };
  }
  if (status === 408 || status === 425 || (status >= 500 && status < 600)) {
    return { kind: "trouble", status };
  }
  return { kind: "refused", status, body: excerpt(textOf(body)) };
}

/**
 * The wait asked for, in the `Retry-After` header or, as this API does it, in
 * the body: `"retry_after": 19`. The longer, if both are there.
 */
function askedWait(reply: RawReply, json: unknown): number | null {
  const header = headerWait(reply.retryAfter, reply.atUnix);
  const seconds = isObject(json) ? json["retry_after"] : undefined;
  if (!isCount(seconds)) return header;
  return Math.max(header ?? 0, seconds * 1000);
}

/** `Retry-After` is seconds, or a date. */
function headerWait(text: string | null, nowUnix: number): number | null {
  const trimmed = text?.trim() ?? "";
  if (/^[0-9]+$/.test(trimmed)) return Number(trimmed) * 1000;
  // Checked first, since `Date.parse` makes a date of almost anything.
  if (!/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(trimmed)) {
    return null;
  }
  const until = Date.parse(trimmed);
  return Number.isNaN(until) ? null : Math.max(0, until - nowUnix * 1000);
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function readPage(
  body: unknown,
  alsoKnown: readonly string[],
): Result<Page, UnknownShape> {
  if (!isObject(body)) return unknownShape("the reply is not an object", body);
  const known = ["data", "pagination", "metadata", ...alsoKnown];
  const stranger = Object.keys(body).find((name) => !known.includes(name));
  if (stranger !== undefined) {
    return unknownShape(
      `the reply has a part we don't know: ${stranger}`,
      body,
    );
  }
  const { data, pagination } = body;
  if (!Array.isArray(data)) {
    return unknownShape("the reply has no data list", body);
  }
  if (!isObject(pagination)) {
    return unknownShape("the reply has no pagination", body);
  }
  const { page, total, totalPages, hasNext } = pagination;
  if (!isCount(page) || !isCount(total) || !isCount(totalPages)) {
    return unknownShape("pagination has a count that isn't one", body);
  }
  if (typeof hasNext !== "boolean") {
    return unknownShape("pagination.hasNext is not true or false", body);
  }
  const records: PatientRecord[] = [];
  for (const sent of data) {
    const record = readRecord(sent, alsoKnown);
    if (!record.ok) return record;
    records.push(record.value);
  }
  return ok({ page, total, totalPages, hasNext, records });
}

export function showNoReply(why: NoReply): string {
  switch (why.kind) {
    case "timeout":
      return "no reply in time";
    case "no_connection":
      return `no connection: ${why.detail}`;
    case "cut_off":
      return `a ${why.detail} reply was cut off`;
    case "too_big":
      return `a ${why.detail} reply was larger than we accept`;
    case "our_side":
      return `a problem on our side: ${why.detail}`;
  }
}

export function showAnswer(answer: Answer): string {
  switch (answer.kind) {
    case "page":
      return `page ${answer.page.page}`;
    case "busy":
      return `asked to slow down (${answer.status})`;
    case "trouble":
      return `a server error (${answer.status})`;
    case "refused":
      return `refused (${answer.status}): ${answer.body}`;
    case "unreadable":
      return `a ${answer.status} that isn't JSON: ${answer.body}`;
    case "unknown_shape":
      return `${answer.shape.what}: ${excerpt(answer.shape.raw)}`;
    case "no_reply":
      return showNoReply(answer.why);
  }
}
