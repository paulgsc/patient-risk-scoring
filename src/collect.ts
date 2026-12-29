/**
 * Collecting every patient, as a state machine: `step(state, answer)` gives the
 * next state, which holds the next request if there is one. No I/O, no clock.
 *
 * Only this file makes a `CompleteDataset`, so nothing later can hold half a
 * list.
 */
import { showAnswer, type Answer, type Page } from "./answer.ts";
import { showReading, type AnyReading } from "./reading.ts";
import { FIELDS, type Field, type PatientRecord } from "./record.ts";
import { err, ok, type Result } from "./result.ts";
import { inTime, waitToRetry, type Policy } from "./retry.ts";

/** Where the patients came from. It stays with them up to the submission. */
export type Source = "live" | "mock";

/** One patient, the same in every read. */
export interface Settled {
  readonly record: PatientRecord;
  /** Readings that some reads left out. */
  readonly sometimesMissing: readonly Field[];
}

declare const complete: unique symbol;

/** Every patient, read several times over, in order of ID. */
export interface CompleteDataset {
  readonly source: Source;
  readonly startedUnix: number;
  readonly reads: number;
  readonly patients: readonly Settled[];
  readonly [complete]: true;
}

/** Why there are no lists. */
export type Stop =
  /** Refused, or out of tries. The answer is the last one. */
  | { readonly kind: "gave_up"; readonly answer: Answer }
  | { readonly kind: "wait_too_long"; readonly ms: number }
  /** The pages never added up. */
  | { readonly kind: "not_whole"; readonly why: string }
  /** The reads differ: one line for each patient and field. */
  | { readonly kind: "disagree"; readonly lines: readonly string[] }
  | { readonly kind: "deadline" };

type Records = ReadonlyMap<string, PatientRecord>;

/** One read under way: pages that agree with each other so far. */
interface PartialRead {
  /** As the first page showed. */
  readonly frame: {
    readonly total: number;
    readonly totalPages: number;
    readonly size: number;
  } | null;
  readonly pages: number;
  readonly records: Records;
}

interface Progress {
  readonly source: Source;
  readonly startedUnix: number;
  readonly current: PartialRead;
  readonly whole: readonly Records[];
  readonly attempt: number;
  readonly restarts: number;
}

export interface Request {
  readonly page: number;
  readonly limit: number;
  readonly waitMs: number;
}

export type State =
  | {
      readonly kind: "reading";
      readonly progress: Progress;
      readonly next: Request;
    }
  | { readonly kind: "complete"; readonly whole: CompleteDataset }
  | { readonly kind: "stopped"; readonly stop: Stop };

const EMPTY: PartialRead = { frame: null, pages: 0, records: new Map() };

export function begin(
  source: Source,
  startedUnix: number,
  policy: Policy,
): State {
  const progress: Progress = {
    source,
    startedUnix,
    current: EMPTY,
    whole: [],
    attempt: 0,
    restarts: 0,
  };
  return request(progress, ok(0), policy);
}

export function step(
  state: Extract<State, { kind: "reading" }>,
  answer: Answer,
  elapsedMs: number,
  policy: Policy,
): State {
  const { progress } = state;
  if (answer.kind !== "page") {
    const attempt = progress.attempt + 1;
    const wait = waitToRetry(answer, attempt, elapsedMs, policy);
    return request({ ...progress, attempt }, wait, policy);
  }

  const pause = inTime(policy.pauseMs, elapsedMs, policy);
  const added = addPage(progress.current, answer.page);
  if (!added.ok) {
    const restarts = progress.restarts + 1;
    const wait =
      restarts > policy.restarts
        ? err<Stop>({ kind: "not_whole", why: added.error })
        : inTime(policy.firstWaitMs, elapsedMs, policy);
    const again = { ...progress, current: EMPTY, attempt: 0, restarts };
    return request(again, wait, policy);
  }

  const current = added.value;
  if (current.pages !== current.frame?.totalPages) {
    return request({ ...progress, current, attempt: 0 }, pause, policy);
  }
  const whole = [...progress.whole, current.records];
  const next = { ...progress, current: EMPTY, whole, attempt: 0 };
  if (whole.length < policy.reads) return request(next, pause, policy);
  const settled = settle(whole);
  if (settled.ok) {
    const { source, startedUnix } = progress;
    const reads = whole.length;
    const patients = settled.value;
    return {
      kind: "complete",
      whole: { source, startedUnix, reads, patients } as CompleteDataset,
    };
  }
  // More reads can settle a value seen once. They can't settle two values, but
  // they show the person how often each came.
  return whole.length < policy.mostReads
    ? request(next, pause, policy)
    : {
        kind: "stopped",
        stop: { kind: "disagree", lines: settled.error },
      };
}

function request(
  progress: Progress,
  wait: Result<number, Stop>,
  policy: Policy,
): State {
  if (!wait.ok) return { kind: "stopped", stop: wait.error };
  const page = progress.current.pages + 1;
  const next = { page, limit: policy.pageSize, waitMs: wait.value };
  return { kind: "reading", progress, next };
}

/** The read with this page in it, or why the pages don't add up. */
function addPage(read: PartialRead, page: Page): Result<PartialRead, string> {
  const rows = page.records.length;
  // The first page's own length is the page size, whatever was asked for: a
  // server may give fewer than asked, and may not say so.
  const { total, totalPages } = page;
  const frame = read.frame ?? { total, totalPages, size: rows };
  if (total !== frame.total || totalPages !== frame.totalPages) {
    return err("the total changed between pages");
  }
  if (total === 0 || frame.size === 0) {
    return err("the API says there are no patients");
  }
  if (totalPages !== Math.ceil(total / frame.size)) {
    return err(
      `${total} patients, ${frame.size} to a page, is not ${totalPages} pages`,
    );
  }
  const asked = read.pages + 1;
  if (page.page !== asked) {
    return err(`asked for page ${asked}, got page ${page.page}`);
  }
  const isLast = asked === totalPages;
  if (page.hasNext === isLast) {
    return err(`page ${asked} of ${totalPages} says hasNext is ${isLast}`);
  }
  const expected = isLast ? total - frame.size * (totalPages - 1) : frame.size;
  if (rows !== expected) {
    return err(`page ${asked} holds ${rows} patients, not ${expected}`);
  }
  const records = new Map(read.records);
  for (const record of page.records) {
    if (records.has(record.id))
      return err(`${record.id} came twice in one read`);
    records.set(record.id, record);
  }
  return ok({ frame, pages: asked, records });
}

/** Every patient, or a line for each thing the reads differ on. */
function settle(
  reads: readonly Records[],
): Result<readonly Settled[], readonly string[]> {
  const ids = [...new Set(reads.flatMap((read) => [...read.keys()]))].sort();
  const patients: Settled[] = [];
  const differ: string[] = [];
  for (const id of ids) {
    const seen = reads.flatMap((read) => read.get(id) ?? []);
    if (seen.length < reads.length) {
      differ.push(`${id}: in ${seen.length} of ${reads.length} reads`);
      continue;
    }
    const blood_pressure = agree(seen.map((record) => record.blood_pressure));
    const temperature = agree(seen.map((record) => record.temperature));
    const age = agree(seen.map((record) => record.age));
    if (blood_pressure.ok && temperature.ok && age.ok) {
      const agreed = {
        age: age.value,
        blood_pressure: blood_pressure.value,
        temperature: temperature.value,
      };
      patients.push({
        record: {
          id,
          blood_pressure: agreed.blood_pressure.reading,
          temperature: agreed.temperature.reading,
          age: agreed.age.reading,
          asText: FIELDS.filter((field) =>
            seen.some((record) => record.asText.includes(field)),
          ),
        },
        sometimesMissing: FIELDS.filter(
          (field) => agreed[field].sometimesMissing,
        ),
      });
    }
    if (!blood_pressure.ok) {
      differ.push(`${id} blood_pressure: ${blood_pressure.error}`);
    }
    if (!temperature.ok) differ.push(`${id} temperature: ${temperature.error}`);
    if (!age.ok) differ.push(`${id} age: ${age.error}`);
  }
  return differ.length === 0 ? ok(patients) : err(differ);
}

/**
 * One reading across every read, and whether some reads left it out.
 *
 * It is missing only if every read lacks it. A value stands if at least two
 * reads gave it and none gave another. Anything else is a difference, told as
 * what was seen and how often. No side is ever picked.
 */
function agree<R extends AnyReading>(
  seen: readonly R[],
): Result<{ readonly reading: R; readonly sometimesMissing: boolean }, string> {
  const times = new Map<string, number>();
  for (const reading of seen) {
    const shown = showReading(reading);
    times.set(shown, (times.get(shown) ?? 0) + 1);
  }
  const present = seen.filter((reading) => reading.kind !== "missing");
  const reading = present[0] ?? seen[0];
  const values = new Set(present.map(showReading)).size;
  if (reading && (values === 0 || (values === 1 && present.length >= 2))) {
    const sometimesMissing = values === 1 && present.length < seen.length;
    return ok({ reading, sometimesMissing });
  }
  const told = [...times].map(
    ([shown, count]) => `${shown} (in ${count} of ${seen.length} reads)`,
  );
  return err(told.join(", "));
}

export function showStop(stop: Stop): string {
  switch (stop.kind) {
    case "gave_up":
      return `gave up. The last answer: ${showAnswer(stop.answer)}`;
    case "wait_too_long":
      return `asked to wait ${Math.floor(stop.ms / 1000)} s, longer than we will`;
    case "not_whole":
      return `the pages never added up: ${stop.why}`;
    case "disagree":
      return `the reads differ:\n  ${stop.lines.join("\n  ")}`;
    case "deadline":
      return "out of time";
  }
}
