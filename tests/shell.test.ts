/** Real HTTP, files and the command itself, all on this machine. */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SavedPort, SavingPort, submitOnce } from "../src/folder.ts";
import { ApiKey, Http } from "../src/http.ts";
import { serve, World } from "../src/mock.ts";
import { collect } from "../src/port.ts";
import { makeReport, showReport } from "../src/report.ts";
import { DEFAULT_POLICY } from "../src/retry.ts";
import { confirm, makeTicket, outcomeOf } from "../src/ticket.ts";

const QUICK = {
  ...DEFAULT_POLICY,
  firstWaitMs: 1,
  longestWaitMs: 1,
  pauseMs: 0,
};
const PATIENTS = [
  { patient_id: "P1", blood_pressure: "150/", temperature: 101, age: 70 },
];

let place: string;
const servers: Server[] = [];

beforeEach(async () => {
  place = await mkdtemp(join(tmpdir(), "risk-"));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) server.close();
  await rm(place, { recursive: true });
});

/** Answers every connection with these bytes, then closes it. Counts them. */
async function rawServer(answer: string, holdMs = 0) {
  let asked = 0;
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => {
      asked += 1;
      setTimeout(() => socket.end(answer), holdMs);
    });
  });
  servers.push(server);
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening);
  });
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, asked: () => asked };
}

const http = (base: string) => new Http({ source: "mock", base }, 500);

const ticket = async () => {
  const whole = await collect(World.with(PATIENTS), QUICK);
  if (!whole.ok) throw new Error(whole.error.kind);
  return makeTicket(makeReport(whole.value));
};

const confirmed = async () => {
  const made = await ticket();
  const right = confirm(made, "mock", made.digest);
  if (!right.ok) throw new Error(right.error);
  return right.value;
};

it("the client tells each way of failing apart", async () => {
  const cut = await rawServer("HTTP/1.1 200 OK\r\ncontent-length: 99\r\n\r\n{");
  expect(await http(cut.base).fetchPage(1, 5)).toMatchObject({
    error: { kind: "cut_off", detail: 200 },
  });
  const slow = await rawServer("", 5_000);
  expect(await http(slow.base).fetchPage(1, 5)).toMatchObject({
    error: { kind: "timeout" },
  });
  const reset = await rawServer("");
  expect(await http(reset.base).fetchPage(1, 5)).toMatchObject({
    error: { kind: "no_connection" },
  });
});

it("a body that is too large is dropped", async () => {
  const huge = await rawServer(
    `HTTP/1.1 200 OK\r\n\r\n${"x".repeat(3 * 1024 * 1024)}`,
  );
  expect(await http(huge.base).fetchPage(1, 5)).toMatchObject({
    error: { kind: "too_big" },
  });
});

it("a redirect is not followed", async () => {
  const other = await rawServer("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
  const first = await rawServer(
    `HTTP/1.1 302 Found\r\nlocation: ${other.base}/\r\ncontent-length: 0\r\n\r\n`,
  );
  expect(await http(first.base).fetchPage(1, 5)).toMatchObject({
    value: { status: 302 },
  });
  expect(other.asked()).toBe(0);
});

it("the key can't be printed, or sent without https", () => {
  const key = new ApiKey(" secret-key ");
  expect(key.header()).toBe("secret-key");
  expect(`${String(key)} ${JSON.stringify({ key })}`).not.toContain("secret");
  expect(() => new ApiKey("secret\nkey")).toThrow(/^(?!.*secret).*API key/);
  expect(
    () => new Http({ source: "live", base: "http://example.test", key }),
  ).toThrow("https");
});

it.each([1, 2, 3, 4, 5, 6])(
  "a saved run reports the same without the network: seed %i",
  async (seed) => {
    const folder = join(place, "run");
    const port = http(await serve(World.fromSeed(seed)));
    const first = await collect(await SavingPort.create(port, folder), QUICK);
    const again = await collect(await SavedPort.open(folder), QUICK);
    expect(again).toEqual(first);
  },
);

it("a reply is saved before it is read, whole", async () => {
  const folder = join(place, "run");
  const no = await rawServer(
    "HTTP/1.1 401 No\r\ncontent-length: 7\r\n\r\nwho are",
  );
  const port = await SavingPort.create(http(no.base), folder);
  expect((await collect(port, QUICK)).ok).toBe(false);
  expect(await readFile(join(folder, "0001.body"), "utf8")).toBe("who are");
  expect((await readdir(folder)).filter((f) => f.endsWith(".part"))).toEqual(
    [],
  );
});

it("a run never writes over another", async () => {
  const folder = join(place, "run");
  await SavingPort.create(World.with(PATIENTS), folder);
  await expect(SavingPort.create(World.with(PATIENTS), folder)).rejects.toThrow(
    "needs a new folder",
  );
});

it("a saved run that was cut short gives no lists", async () => {
  const folder = join(place, "run");
  const port = await SavingPort.create(World.with(PATIENTS), folder);
  expect((await collect(port, QUICK)).ok).toBe(true);
  await rm(join(folder, "0003.json"));
  expect(await collect(await SavedPort.open(folder), QUICK)).toMatchObject({
    error: { answer: { why: { kind: "our_side" } } },
  });
});

it("a ticket needs its own digest and its own place", async () => {
  const made = await ticket();
  expect(confirm(made, "live", made.digest)).toMatchObject({
    error: "wrong_place",
  });
  expect(confirm(made, "mock", "yes")).toMatchObject({ error: "wrong_digest" });
  expect(confirm(made, "mock", made.digest).ok).toBe(true);
});

it("a submission sends the three lists", async () => {
  const body =
    '{"data_quality_issues":["P1"],"fever_patients":["P1"],"high_risk_patients":["P1"]}';
  expect((await ticket()).body).toBe(body);
  const port = http(await serve(World.with([])));
  const outcome = outcomeOf(await port.submit(await confirmed()));
  expect(outcome.kind).toBe("accepted");
  expect(outcome.body).toContain('"high_risk_patients":1');
});

it.each([
  ["a 500", "HTTP/1.1 500 Oops\r\ncontent-length: 4\r\n\r\nlost", 0],
  ["a 504", "HTTP/1.1 504 Slow\r\ncontent-length: 0\r\n\r\n", 0],
  ["a timeout", "", 2_000],
  ["a dropped connection", "", 0],
  ["half a reply", "HTTP/1.1 200 OK\r\ncontent-length: 99\r\n\r\n{", 0],
  [
    "a 200 that says no",
    'HTTP/1.1 200 OK\r\ncontent-length: 17\r\n\r\n{"success":false}',
    0,
  ],
])(
  "an unclear submission is unknown and is sent once: %s",
  async (_, answer, hold) => {
    const server = await rawServer(answer, hold);
    const outcome = outcomeOf(
      await http(server.base).submit(await confirmed()),
    );
    expect(outcome.kind).toBe("unknown");
    expect(server.asked()).toBe(1);
  },
);

it("a submission that is refused says so", async () => {
  const server = await rawServer(
    "HTTP/1.1 422 No\r\ncontent-length: 3\r\n\r\nwhy",
  );
  const outcome = outcomeOf(await http(server.base).submit(await confirmed()));
  expect(outcome).toEqual({ kind: "refused", status: 422, body: "why" });
});

it("a folder is submitted once, and keeps what came of it", async () => {
  const server = await rawServer("HTTP/1.1 500 Oops\r\n\r\nlost");
  const once = async () =>
    submitOnce(place, await confirmed(), (it) => http(server.base).submit(it));
  expect((await once()).kind).toBe("unknown");
  await expect(once()).rejects.toThrow("submitted already");
  expect(server.asked()).toBe(1);
  expect(await readFile(join(place, "outcome.txt"), "utf8")).toContain("lost");
});

/** What `fetch` is given, by a client for the real address. */
async function liveRequests(use: (http: Http) => Promise<unknown>) {
  const sent: Request[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    sent.push(new Request(url, init));
    return Promise.resolve(new Response("{}"));
  });
  const key = new ApiKey("the-key");
  const base = "https://example.test/api/";
  await use(new Http({ source: "live", base, key }));
  return Promise.all(
    sent.map(async (it) => ({
      asked: `${it.method} ${it.url}`,
      key: it.headers.get("x-api-key"),
      type: it.headers.get("content-type"),
      redirect: it.redirect,
      body: await it.text(),
    })),
  );
}

const ALWAYS = {
  key: "the-key",
  type: "application/json",
  redirect: "manual",
};

it("a page is asked for exactly as the brief says", async () => {
  const { pageSize } = DEFAULT_POLICY;
  const sent = await liveRequests((it) => it.fetchPage(2, pageSize));
  expect(sent).toEqual([
    {
      ...ALWAYS,
      asked: "GET https://example.test/api/patients?page=2&limit=20",
      body: "",
    },
  ]);
});

it("a submission is sent exactly as the brief says", async () => {
  // Real data can only come from the real API, so the source is stated here.
  const whole = await collect(World.with(PATIENTS), QUICK);
  if (!whole.ok) throw new Error(whole.error.kind);
  const report = makeReport({ ...whole.value, source: "live" });
  expect(showReport(report)).toContain("1 patients from the live API");
  const made = makeTicket(report);
  const right = confirm(made, "live", made.digest);
  if (!right.ok) throw new Error(right.error);
  expect(await liveRequests((it) => it.submit(right.value))).toEqual([
    {
      ...ALWAYS,
      asked: "POST https://example.test/api/submit-assessment",
      body: made.body,
    },
  ]);
});

it("lists from the mock are never sent to the real address", async () => {
  const mocked = await confirmed();
  expect(await liveRequests((it) => it.submit(mocked))).toEqual([]);
});

/** The command, with these settings and no others of ours. */
function command(args: readonly string[], settings: NodeJS.ProcessEnv = {}) {
  const { ASSESSMENT_API_KEY: _, ASSESSMENT_API_URL: __, ...env } = process.env;
  return new Promise<{ code: number; out: string; errors: string }>((done) => {
    execFile(
      process.execPath,
      ["src/main.ts", ...args],
      { env: { ...env, ...settings } },
      (error, out, errors) => done({ code: error ? 1 : 0, out, errors }),
    );
  });
}

it("the real API needs the live flag, an address and a key", async () => {
  const folder = join(place, "run");
  const url = { ASSESSMENT_API_URL: "https://example.test" };
  const [noFlag, noUrl, noKey] = await Promise.all([
    command(["collect", folder]),
    command(["collect", folder, "--live"]),
    command(["collect", folder, "--live"], url),
  ]);
  expect(noFlag.errors).toContain("add --live");
  expect(noUrl.errors).toContain("ASSESSMENT_API_URL is not set");
  expect(noKey.errors).toContain("ASSESSMENT_API_KEY is not set");
  expect(await readdir(place)).toEqual([]);
});

it("wrong options are told in one line", async () => {
  const folder = join(place, "run");
  const told = await Promise.all([
    command(["mock", folder, "--sed", "3"]),
    command(["mock", folder, "--seed"]),
    command(["mock", folder, "--seed", "x"]),
    command(["mock"]),
  ]);
  for (const { code, errors } of told) {
    expect(code).toBe(1);
    expect(errors).toMatch(/^Stopped: /);
    expect(errors).not.toContain("    at ");
  }
});

it("the whole path works against the mock", async () => {
  const folder = join(place, "run");
  const first = await command(["mock", folder, "--seed", "4"]);
  expect(first.out).toContain("patients from our mock");
  expect((await command(["replay", folder])).out).toBe(first.out);
  expect((await command(["scores", folder])).out).toMatch(
    /^\{"data_quality_issues":\[/,
  );

  const digest = first.out.trim().split(" ").at(-1) ?? "";
  const submit = (typed: string, ...more: string[]) =>
    command(["submit", folder, "--confirm", typed, ...more]);
  expect((await submit(digest, "--live")).errors).toContain(
    "mock data can't go to the live API",
  );
  expect((await submit("nope")).code).toBe(1);
  expect((await submit(digest)).out).toContain("Accepted.");
  expect((await submit(digest)).errors).toContain("submitted already");
}, 30_000);
