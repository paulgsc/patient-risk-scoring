/**
 * Every reply, saved before it is read. A run can be told again from its folder
 * alone, and a submission is always built from one.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NoReply, RawReply, Sent } from "./answer.ts";
import type { Source } from "./collect.ts";
import type { Port } from "./port.ts";
import { isObject } from "./record.ts";
import { err, ok } from "./result.ts";
import {
  outcomeOf,
  showOutcome,
  type Confirmed,
  type Outcome,
} from "./ticket.ts";

interface Run {
  readonly source: Source;
  readonly started_unix: number;
}

/** One request and what came of it. A reply's body is in its own file. */
interface Exchange {
  readonly page: number;
  readonly limit: number;
  readonly elapsed_ms: number;
  readonly came:
    | {
        readonly reply: {
          readonly status: number;
          readonly retry_after: string | null;
          readonly at_unix: number;
        };
      }
    | { readonly nothing: NoReply };
}

const numbered = (count: number) => String(count).padStart(4, "0");

/** Whole or not at all: a half-written file never has the real name. */
async function writeWhole(path: string, data: string | Uint8Array) {
  const part = `${path}.part`;
  await writeFile(part, data, { flush: true });
  await rename(part, path);
}

/** Our own file, so its shape is trusted once it is an object. */
async function readOwn<T>(path: string): Promise<T> {
  const json: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isObject(json)) throw new Error(`${path} is not one of our files`);
  return json as T;
}

const ourSide = (what: string, error: unknown): Sent =>
  err({ kind: "our_side", detail: `${what}: ${String(error)}` });

/** Passes requests on, and saves each answer before handing it back. */
export class SavingPort implements Port {
  readonly #port: Port;
  readonly #folder: string;
  #count = 0;

  private constructor(port: Port, folder: string) {
    this.#port = port;
    this.#folder = folder;
  }

  /** Rejects if the folder exists already, or can't be made. */
  static async create(port: Port, folder: string): Promise<SavingPort> {
    if ((await mkdir(folder, { recursive: true })) === undefined) {
      throw new Error(`${folder} exists already; each run needs a new folder`);
    }
    const run: Run = { source: port.source, started_unix: port.startedUnix };
    await writeWhole(join(folder, "run.json"), JSON.stringify(run));
    return new SavingPort(port, folder);
  }

  get source(): Source {
    return this.#port.source;
  }

  get startedUnix(): number {
    return this.#port.startedUnix;
  }

  elapsedMs(): number {
    return this.#port.elapsedMs();
  }

  wait(ms: number): Promise<void> {
    return this.#port.wait(ms);
  }

  async fetchPage(page: number, limit: number): Promise<Sent> {
    const sent = await this.#port.fetchPage(page, limit);
    this.#count += 1;
    try {
      await this.#save(page, limit, sent);
    } catch (error) {
      return ourSide("the reply could not be saved", error);
    }
    return sent;
  }

  async #save(page: number, limit: number, sent: Sent): Promise<void> {
    const name = join(this.#folder, numbered(this.#count));
    if (sent.ok) await writeWhole(`${name}.body`, sent.value.body);
    const exchange: Exchange = {
      page,
      limit,
      elapsed_ms: this.elapsedMs(),
      came: sent.ok
        ? { reply: withoutBody(sent.value) }
        : { nothing: sent.error },
    };
    await writeWhole(`${name}.json`, JSON.stringify(exchange));
  }
}

const withoutBody = ({ status, retryAfter, atUnix }: RawReply) => ({
  status,
  retry_after: retryAfter,
  at_unix: atUnix,
});

/** A saved run, answering as it did the first time. */
export class SavedPort implements Port {
  readonly source: Source;
  readonly startedUnix: number;
  readonly #folder: string;
  #count = 0;
  #elapsedMs = 0;

  private constructor(run: Run, folder: string) {
    this.source = run.source;
    this.startedUnix = run.started_unix;
    this.#folder = folder;
  }

  /** Rejects if there is no saved run there. */
  static async open(folder: string): Promise<SavedPort> {
    const run = await readOwn<Run>(join(folder, "run.json"));
    if (run.source !== "live" && run.source !== "mock") {
      throw new Error("run.json doesn't say where the data came from");
    }
    return new SavedPort(run, folder);
  }

  elapsedMs(): number {
    return this.#elapsedMs;
  }

  async wait(): Promise<void> {}

  async fetchPage(page: number, limit: number): Promise<Sent> {
    this.#count += 1;
    const name = join(this.#folder, numbered(this.#count));
    try {
      const exchange = await readOwn<Exchange>(`${name}.json`);
      if (exchange.page !== page || exchange.limit !== limit) {
        throw new Error("the saved run asked for something else here");
      }
      this.#elapsedMs = exchange.elapsed_ms;
      const { came } = exchange;
      if ("nothing" in came) return err(came.nothing);
      return ok({
        status: came.reply.status,
        retryAfter: came.reply.retry_after,
        atUnix: came.reply.at_unix,
        body: await readFile(`${name}.body`),
      });
    } catch (error) {
      return ourSide(`saved reply ${this.#count}`, error);
    }
  }
}

/**
 * Submits a folder's lists. The folder is marked before sending, and it can be
 * marked once, so an unclear submission can't be sent again from it.
 */
export async function submitOnce(
  folder: string,
  confirmed: Confirmed,
  send: (confirmed: Confirmed) => Promise<Sent>,
): Promise<Outcome> {
  const marker = join(folder, "submitted.json");
  try {
    await writeFile(marker, confirmed.body, { flag: "wx", flush: true });
  } catch (error) {
    throw new Error(
      `not sent: this folder may have been submitted already (${String(error)})`,
    );
  }
  const outcome = outcomeOf(await send(confirmed));
  await writeWhole(join(folder, "outcome.txt"), showOutcome(outcome));
  return outcome;
}
