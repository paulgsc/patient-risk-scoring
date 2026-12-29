/**
 * An unreliable API of our own, for tests and the `mock` command. It fails more
 * often, and in more ways, than the real one was seen to.
 *
 * Each patient is built from the scores it should get, so the right lists are
 * known without running any of our scoring.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Sent } from "./answer.ts";
import type { Port } from "./port.ts";
import { err, ok } from "./result.ts";

/** A small seeded generator (SplitMix64), so a run can be told again. */
export class Dice {
  #state: bigint;

  constructor(seed: number) {
    this.#state = BigInt(seed);
  }

  /** 0 up to, not including, `below`. */
  roll(below: number): number {
    const wrap = (n: bigint) => BigInt.asUintN(64, n);
    this.#state = wrap(this.#state + 0x9e3779b97f4a7c15n);
    let z = this.#state;
    z = wrap((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = wrap((z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return Number((z ^ (z >> 31n)) % BigInt(Math.max(below, 1)));
  }

  pick<T>(from: readonly [T, ...T[]]): T {
    return from[this.roll(from.length)] ?? from[0];
  }

  /** True this many times in 1,000. */
  chance(in1000: number): boolean {
    return this.roll(1000) < in1000;
  }
}

/** How often each thing goes wrong, in 1,000. */
interface Habits {
  /** A whole request fails, or its reply has an odd shape. */
  readonly failing: number;
  /** One reading is left out of one reply. */
  readonly leavesOut: number;
  /** One reading is garbled in one reply. */
  readonly garbles: number;
  /** Two patients change pages in one reply. */
  readonly shifts: number;
  /** The total is wrong in one reply. */
  readonly miscounts: number;
  /** One record is renamed or nested in one reply. */
  readonly reshapes: number;
  /** Page 2 always nests its readings. */
  readonly alwaysNests: boolean;
}

const NO_HABITS: Habits = {
  failing: 0,
  leavesOut: 0,
  garbles: 0,
  shifts: 0,
  miscounts: 0,
  reshapes: 0,
  alwaysNests: false,
};

export type Json = Record<string, unknown>;
type Values = readonly [unknown, ...unknown[]];

/** Values, and the score each must get. Boundaries are included. */
const READINGS: readonly {
  readonly field: string;
  readonly good: readonly [Choice, ...Choice[]];
  readonly bad: Values;
}[] = [
  {
    field: "blood_pressure",
    good: [
      { values: ["119/79", "110/70", " 118 / 76 "], score: 0 },
      { values: ["120/79", "129/60"], score: 1 },
      { values: ["130/79", "139/70", "110/80", "125/89"], score: 2 },
      { values: ["140/70", "110/90", "180/120"], score: 3 },
    ],
    bad: [null, "", "150/", "/90", "INVALID", "N/A", 120, "120/80/60"],
  },
  {
    field: "temperature",
    good: [
      { values: [98.6, 99.5, "97.9"], score: 0 },
      { values: [99.6, 100.9, "100.2"], score: 1 },
      { values: [101, 101.0, 103.4, "102.5"], score: 2 },
    ],
    bad: [null, "", "TEMP_ERROR", "invalid", "99.6F"],
  },
  {
    field: "age",
    good: [
      { values: [39, 18, "25"], score: 0 },
      { values: [40, 65, "52"], score: 1 },
      { values: [66, 91, "70"], score: 2 },
    ],
    bad: [null, "", "fifty-three", "unknown", true],
  },
];

interface Choice {
  readonly values: Values;
  readonly score: number;
}

/** Answers directly, on a clock that moves only when waited on. */
export class World implements Port {
  readonly source = "mock";
  readonly startedUnix = 0;
  readonly patients: Json[] = [];
  /** The right lists. */
  readonly highRisk = new Set<string>();
  readonly fever = new Set<string>();
  readonly invalid = new Set<string>();
  readonly #habits: Habits;
  /** The most it gives on a page, whatever is asked. */
  readonly #largestPage: number;
  readonly #dice: Dice;
  #clockMs = 0;

  private constructor(habits: Habits, largestPage: number, dice: Dice) {
    this.#habits = habits;
    this.#largestPage = largestPage;
    this.#dice = dice;
  }

  /** About 50 patients and habits, all decided by the seed. */
  static fromSeed(seed: number): World {
    const dice = new Dice(seed);
    // In this order: the seed's rolls are used up one by one.
    const habits: Habits = {
      failing: dice.pick([80, 80, 150, 300]),
      leavesOut: dice.pick([0, 0, 5, 30]),
      garbles: dice.pick([0, 0, 0, 0, 2]),
      shifts: dice.pick([0, 0, 20, 100]),
      miscounts: dice.pick([0, 0, 20]),
      reshapes: dice.pick([0, 0, 5]),
      alwaysNests: dice.chance(50),
    };
    const largestPage = dice.pick([5, 10, 20, 20]);
    const count = 45 + dice.roll(11);
    const world = new World(habits, largestPage, dice);
    for (let n = 1; n <= count; n += 1) {
      world.#addPatient(`DEMO${String(n).padStart(3, "0")}`);
    }
    return world;
  }

  /** These records and no bad habits. The right lists are the caller's to know. */
  static with(patients: readonly Json[]): World {
    const world = new World(NO_HABITS, 20, new Dice(0));
    world.patients.push(...patients);
    return world;
  }

  #addPatient(id: string): void {
    const record: Json = { patient_id: id, name: "TestPatient" };
    let total = 0;
    for (const { field, good, bad } of READINGS) {
      if (this.#dice.chance(50)) {
        this.invalid.add(id);
        if (this.#dice.chance(800)) record[field] = this.#dice.pick(bad);
        continue;
      }
      const { values, score } = this.#dice.pick(good);
      record[field] = this.#dice.pick(values);
      total += score;
      if (field === "temperature" && score > 0) this.fever.add(id);
    }
    if (total >= 4) this.highRisk.add(id);
    this.patients.push(record);
  }

  elapsedMs(): number {
    return this.#clockMs;
  }

  async wait(ms: number): Promise<void> {
    this.#clockMs += ms;
  }

  async fetchPage(page: number, limit: number): Promise<Sent> {
    return this.reply(page, limit);
  }

  /** One reply, with whatever goes wrong this time. */
  reply(page: number, limit: number): Sent {
    this.#clockMs += 150;
    if (this.#dice.chance(this.#habits.failing)) return this.#failure();
    const size = Math.min(limit, this.#largestPage);
    const patients = this.#inOrder();
    const data = patients
      .slice((page - 1) * size, page * size)
      .map((record) => this.#disturb(record, page));
    const miscount = this.#dice.chance(this.#habits.miscounts) ? 1 : 0;
    const total = patients.length - miscount;
    const totalPages = Math.ceil(total / size);
    const hasNext = page < totalPages;
    const pagination = {
      page,
      limit,
      total,
      totalPages,
      hasNext,
      hasPrevious: page > 1,
    };
    const body = { data, pagination, metadata: { version: "mock" } };
    return this.#raw(200, null, JSON.stringify(body));
  }

  /** The patients, sometimes with two of them swapped. */
  #inOrder(): readonly Json[] {
    if (!this.#dice.chance(this.#habits.shifts)) return this.patients;
    const { length } = this.patients;
    const [a, b] = [this.#dice.roll(length), this.#dice.roll(length)];
    return this.patients.map(
      (record, n) => this.patients[n === a ? b : n === b ? a : n] ?? record,
    );
  }

  #disturb(sent: Json, page: number): Json {
    const record = { ...sent };
    for (const { field } of READINGS) {
      if (this.#dice.chance(this.#habits.leavesOut)) delete record[field];
      if (this.#dice.chance(this.#habits.garbles)) record[field] = "ERR";
    }
    const nests = this.#habits.alwaysNests && page === 2;
    if (nests || this.#dice.chance(this.#habits.reshapes)) {
      const reading = record["temperature"] ?? null;
      delete record["temperature"];
      if (nests || this.#dice.chance(500)) {
        record["vitals"] = { temperature: reading };
      } else {
        record["temp"] = reading;
      }
    }
    return record;
  }

  #failure(): Sent {
    switch (this.#dice.roll(14)) {
      case 0:
        return err({ kind: "timeout" });
      case 1:
        return err({ kind: "no_connection", detail: "reset" });
      case 2:
        return err({ kind: "cut_off", detail: 200 });
      case 3:
        return this.#raw(429, null, "slow down");
      case 4:
        return this.#raw(429, "2", "slow down");
      case 5:
        // A minute after 1970 began, on a clock that starts at 0.
        return this.#raw(429, "Thu, 01 Jan 1970 00:01:00 GMT", "slow down");
      case 6:
        return this.#raw(502, null, "<html>Bad gateway</html>");
      case 7:
        return this.#raw(504, null, "");
      case 8:
        return this.#raw(200, null, "<html>Please wait</html>");
      case 9:
        return this.#raw(200, null, '{"error":"Internal error"}');
      case 10:
        return this.#raw(200, null, '{"patients":[],"page":1}');
      case 11:
        return this.#raw(200, null, '{"data":[],"pagination":{"page":1,');
      case 12:
        return this.#raw(500, null, '{"error":"Internal error"}');
      default:
        return this.#raw(503, null, "");
    }
  }

  #raw(status: number, retryAfter: string | null, body: string): Sent {
    const atUnix = Math.floor(this.#clockMs / 1000);
    return ok({ status, retryAfter, atUnix, body: Buffer.from(body) });
  }
}

/** The same world over HTTP, on a free port of this machine. Gives its base URL. */
export async function serve(world: World): Promise<string> {
  const server = createServer((request, response) => {
    const { pathname, searchParams: asked } = new URL(
      request.url ?? "",
      "http://mock",
    );
    const route = `${request.method} ${pathname}`;
    if (route === "POST /api/submit-assessment") {
      let sent = "";
      request.on("data", (chunk: Buffer) => (sent += chunk.toString()));
      request.on("end", () => response.end(marks(sent)));
      return;
    }
    if (route !== "GET /api/patients") {
      response.writeHead(404).end();
      return;
    }
    const page = Number(asked.get("page") ?? 1);
    const reply = world.reply(page, Number(asked.get("limit") ?? 5));
    if (!reply.ok) {
      response.writeHead(504).end();
      return;
    }
    const { status, retryAfter, body } = reply.value;
    if (retryAfter !== null) response.setHeader("retry-after", retryAfter);
    response.writeHead(status).end(body);
  });
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening);
  });
  // The command ends when its work does, whatever is still listening.
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
}

function marks(sent: string): string {
  const lists = JSON.parse(sent) as Record<string, readonly string[]>;
  const submitted = Object.entries(lists).map(([name, ids]) => [
    name,
    ids.length,
  ]);
  return JSON.stringify({
    success: true,
    message: "This is the mock. It gives no marks.",
    submitted: Object.fromEntries(submitted) as unknown,
  });
}
