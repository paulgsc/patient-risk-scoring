/** What each way of failing leads to. The API here is a script, with no network. */
import { describe, expect, it } from "vitest";
import { readAnswer, type Sent } from "../src/answer.ts";
import { showStop, type CompleteDataset, type Stop } from "../src/collect.ts";
import { Dice, World, type Json } from "../src/mock.ts";
import { collect, type Port } from "../src/port.ts";
import { makeReport } from "../src/report.ts";
import { err, ok, type Result } from "../src/result.ts";
import { DEFAULT_POLICY, type Policy } from "../src/retry.ts";

const reply = (
  status: number,
  body = "",
  retryAfter: string | null = null,
): Sent => ok({ status, retryAfter, atUnix: 0, body: Buffer.from(body) });

interface Body {
  data: Json[];
  pagination: Json;
}

/** Gets the request's number, page and body. May alter the body, or replace the reply. */
type Change = (request: number, page: number, body: Body) => Sent | void;

/** Ten patients, five to a page, all high risk with a fever. */
class Script implements Port {
  readonly source = "mock";
  readonly startedUnix = 0;
  requests = 0;
  clockMs = 0;
  readonly #change: Change;
  readonly #total: number;

  constructor(change: Change = () => {}, total = 10) {
    this.#change = change;
    this.#total = total;
  }

  elapsedMs() {
    return this.clockMs;
  }

  async wait(ms: number) {
    this.clockMs += ms;
  }

  async fetchPage(page: number) {
    this.requests += 1;
    const total = this.#total;
    const totalPages = Math.ceil(total / 5);
    const data = Array.from({ length: total }, (_, n) => ({
      patient_id: `P${String(n + 1).padStart(3, "0")}`,
      blood_pressure: "150/95",
      temperature: 101.5,
      age: 70,
    })).slice((page - 1) * 5, page * 5);
    const hasNext = page < totalPages;
    const body: Body = {
      data,
      pagination: { page, limit: 5, total, totalPages, hasNext },
    };
    const instead = this.#change(this.requests, page, body);
    return instead ?? reply(200, JSON.stringify(body));
  }
}

async function run(change: Change, policy: Policy = DEFAULT_POLICY) {
  const script = new Script(change);
  return { whole: await collect(script, policy), script };
}

type Whole = Result<CompleteDataset, Stop>;

/** All ten, in both lists. */
function expectRight(whole: Whole, said = "") {
  if (!whole.ok) throw new Error(`${said}: ${showStop(whole.error)}`);
  const { lists } = makeReport(whole.value);
  expect(lists.high_risk_patients, said).toHaveLength(10);
  expect(lists.fever_patients, said).toHaveLength(10);
  expect(lists.data_quality_issues, said).toEqual([]);
}

function stopOf(whole: Whole): Stop {
  if (whole.ok) throw new Error("it gave lists");
  return whole.error;
}

const firstRecord = (body: Body): Json => body.data[0] ?? {};

it.each<[string, Sent]>([
  ["a timeout", err({ kind: "timeout" })],
  ["no connection", err({ kind: "no_connection", detail: "reset" })],
  ["a body cut off", err({ kind: "cut_off", detail: 200 })],
  ["a body too big", err({ kind: "too_big", detail: 200 })],
  ["408", reply(408)],
  ["429", reply(429)],
  ["500", reply(500)],
  ["502 with HTML", reply(502, "<html>")],
  ["503", reply(503)],
  ["504", reply(504)],
  ["200 with nothing", reply(200)],
  ["200 with HTML", reply(200, "<html>")],
  ["200 with half the JSON", reply(200, '{"data":[{"patient_id')],
  ["200 with an error", reply(200, '{"error":"Internal error"}')],
  ["200 with no pagination", reply(200, '{"data":[]}')],
  [
    "the second format the real API was seen to use",
    reply(
      200,
      '{"patients":[],"count":0,"total_records":10,"current_page":2,"per_page":5}',
    ),
  ],
])("%s, once, is asked again", async (said, sent) => {
  const { whole, script } = await run((n) => (n === 2 ? sent : undefined));
  expectRight(whole, said);
  expect(script.requests).toBe(4 * 2 + 1);
});

it("a failure that stays stops after eight tries and says what it was", async () => {
  const { whole, script } = await run(() => reply(502, "<html>"));
  expect(stopOf(whole)).toEqual({
    kind: "gave_up",
    answer: { kind: "trouble", status: 502 },
  });
  expect(script.requests).toBe(8);
});

it.each([301, 302, 400, 401, 403, 404])(
  "a plain no (%i) is not asked again",
  async (status) => {
    const { whole, script } = await run(() => reply(status, "no"));
    expect(stopOf(whole)).toEqual({
      kind: "gave_up",
      answer: { kind: "refused", status, body: "no" },
    });
    expect(script.requests).toBe(1);
  },
);

describe("rate limits", () => {
  it("a one-minute limit that says nothing is waited out", async () => {
    const script: Script = new Script(() =>
      script.clockMs < 60_000 ? reply(429) : undefined,
    );
    expectRight(await collect(script, DEFAULT_POLICY));
  });

  const inBody = '{"error":"Rate limit exceeded","retry_after":19}';
  it.each([
    ["seconds in the header", "", "90", 90_000],
    ["a date in the header", "", "Thu, 01 Jan 1970 00:01:30 GMT", 90_000],
    ["seconds in the body, as the real API does it", inBody, null, 19_000],
    ["both, the header's longer", inBody, "40", 40_000],
    ["both, the body's longer", inBody, "2", 19_000],
  ])("the wait asked for is obeyed: %s", async (_, body, header, least) => {
    const { whole, script } = await run((n) =>
      n === 1 ? reply(429, body, header) : undefined,
    );
    expectRight(whole);
    expect(script.clockMs).toBeGreaterThanOrEqual(least);
    expect(script.clockMs).toBeLessThan(least + 10_000);
  });

  it("a header that is neither seconds nor a date is left alone", async () => {
    const { whole, script } = await run((n) =>
      n === 1 ? reply(429, "", "May 2099") : undefined,
    );
    expectRight(whole);
    expect(script.clockMs).toBeLessThan(10_000);
  });

  it("a wait of an hour stops the run", async () => {
    const { whole, script } = await run(() => reply(429, "", "3600"));
    expect(stopOf(whole)).toEqual({ kind: "wait_too_long", ms: 3_600_000 });
    expect(script.requests).toBe(1);
  });
});

it("the whole run has a deadline", async () => {
  const policy = { ...DEFAULT_POLICY, deadlineMs: 10_000 };
  const { whole, script } = await run(() => reply(500), policy);
  expect(stopOf(whole)).toEqual({ kind: "deadline" });
  expect(script.clockMs).toBeLessThanOrEqual(10_000);
});

it.each<[string, (record: Json) => void]>([
  [
    "vitals",
    (record) => {
      record["vitals"] = { temperature: record["temperature"] };
      delete record["temperature"];
    },
  ],
  [
    "bloodPressure",
    (record) => {
      record["bloodPressure"] = record["blood_pressure"];
      delete record["blood_pressure"];
    },
  ],
  [
    "blood_pressure is nested",
    (record) => {
      record["blood_pressure"] = { systolic: 150, diastolic: 95 };
    },
  ],
  [
    "patient_id",
    (record) => {
      delete record["patient_id"];
    },
  ],
])(
  "a renamed or nested field stops and is never called missing: %s",
  async (name, reshape) => {
    // Every time, on page 2 only.
    const { whole } = await run((_, page, body) => {
      if (page === 2) reshape(firstRecord(body));
    });
    const stop = stopOf(whole);
    expect(stop).toMatchObject({ answer: { kind: "unknown_shape" } });
    expect(showStop(stop)).toContain(name);
  },
);

it("a field a person has looked at can be let through", () => {
  const sent = reply(
    200,
    JSON.stringify({
      data: [{ patient_id: "P1", age: 3, ward: "B" }],
      pagination: { page: 1, total: 1, totalPages: 1, hasNext: false },
    }),
  );
  expect(readAnswer(sent, []).kind).toBe("unknown_shape");
  expect(readAnswer(sent, ["ward"]).kind).toBe("page");
});

describe("reads that differ", () => {
  it("a reading left out once is taken from the other reads, and shown", async () => {
    const { whole } = await run((n, _, body) => {
      if (n === 1) delete firstRecord(body)["temperature"];
    });
    expectRight(whole);
    expect(whole.ok && makeReport(whole.value).looks).toContainEqual({
      kind: "sometimes_missing",
      id: "P001",
      field: "temperature",
    });
  });

  it("a reading left out of the first three reads is not called missing", async () => {
    // Two pages to a read, so requests 1, 3 and 5 are page 1 of the first three.
    const { whole, script } = await run((n, _, body) => {
      if (n < 6 && n % 2 === 1) delete firstRecord(body)["temperature"];
    });
    expectRight(whole);
    expect(script.requests).toBe(5 * 2);
  });

  it("a reading seen only once is neither used nor called missing", async () => {
    const { whole } = await run((n, page, body) => {
      if (n !== 1 && page === 1) delete firstRecord(body)["temperature"];
    });
    expect(stopOf(whole)).toEqual({
      kind: "disagree",
      lines: [
        "P001 temperature: 101.5 (in 1 of 8 reads), missing (in 7 of 8 reads)",
      ],
    });
  });

  it("a reading that differs stops the run, field by field", async () => {
    const { whole } = await run((n, _, body) => {
      if (n !== 1) return;
      firstRecord(body)["temperature"] = "TEMP_ERROR";
      firstRecord(body)["age"] = 7;
    });
    expect(stopOf(whole)).toEqual({
      kind: "disagree",
      lines: [
        'P001 temperature: "TEMP_ERROR" (in 1 of 8 reads), 101.5 (in 7 of 8 reads)',
        "P001 age: 7 (in 1 of 8 reads), 70 (in 7 of 8 reads)",
      ],
    });
  });

  it("an ID that changes between reads stops the run", async () => {
    const { whole } = await run((n, _, body) => {
      if (n === 1) firstRecord(body)["patient_id"] = "Q001";
    });
    expect(stopOf(whole)).toEqual({
      kind: "disagree",
      lines: ["P001: in 7 of 8 reads", "Q001: in 1 of 8 reads"],
    });
  });
});

it.each<[string, (page: number, body: Body) => void]>([
  ["a patient lost", (page, body) => page === 2 && body.data.pop()],
  ["the first page short", (page, body) => page === 1 && body.data.pop()],
  [
    "a patient twice",
    (page, body) => {
      if (page === 2) firstRecord(body)["patient_id"] = "P001";
    },
  ],
  ["page 1 for page 2", (_, body) => (body.pagination["page"] = 1)],
  ["a wrong total", (_, body) => (body.pagination["total"] = 11)],
  [
    "a total smaller than the pages",
    (_, body) => (body.pagination["total"] = 3),
  ],
  ["a total that moves", (page, body) => (body.pagination["total"] = 8 + page)],
  ["hasNext stuck", (_, body) => (body.pagination["hasNext"] = true)],
  [
    "an empty list",
    (_, body) => {
      body.data = [];
      body.pagination = { page: 1, total: 0, totalPages: 0, hasNext: false };
    },
  ],
])("pages that do not add up stop the run: %s", async (_, change) => {
  const { whole } = await run((_n, page, body) => void change(page, body));
  expect(stopOf(whole).kind).toBe("not_whole");
});

it("a smaller page than asked for is followed", async () => {
  // The policy asks for 20 and this API gives 5, whatever it says.
  const { whole } = await run((_, _page, body) => {
    body.pagination["limit"] = 20;
  });
  expectRight(whole);
});

it("patients left out, with a total to match, can only be seen in the count", async () => {
  const whole = await collect(new Script(() => {}, 8), DEFAULT_POLICY);
  expect(whole.ok && makeReport(whole.value).looks).toContainEqual({
    kind: "count",
    count: 8,
  });
});

/**
 * 1,000 different worlds of about 50 patients. Each ends with the lists the
 * patients were built to give, or stops. None ends with other lists.
 */
it("a thousand unreliable APIs give the right lists or none", async () => {
  const seeds = new Dice(20_261_229);
  let finished = 0;
  const stopped: Record<string, number> = {};
  for (let n = 0; n < 1000; n += 1) {
    const seed = seeds.roll(2 ** 30);
    const world = World.fromSeed(seed);
    const whole = await collect(world, DEFAULT_POLICY);
    if (whole.ok) {
      const { lists, rows } = makeReport(whole.value);
      expect(lists, `seed ${seed}`).toEqual({
        data_quality_issues: [...world.invalid],
        fever_patients: [...world.fever],
        high_risk_patients: [...world.highRisk],
      });
      expect(rows).toHaveLength(world.patients.length);
      finished += 1;
    } else {
      stopped[whole.error.kind] = (stopped[whole.error.kind] ?? 0) + 1;
    }
  }
  console.log(`${finished} of 1000 finished, all right. Stopped:`, stopped);
  expect(finished).toBeGreaterThan(500);
}, 60_000);
