/** The HTTP client: status and bytes, or why there are none. It judges nothing. */
import type { NoReply, Sent } from "./answer.ts";
import type { Source } from "./collect.ts";
import type { Port } from "./port.ts";
import { err, ok } from "./result.ts";
import type { Confirmed } from "./ticket.ts";

const LARGEST_BODY = 2 * 1024 * 1024;
const ONE_REQUEST_MS = 20_000;

/** The key. `#text` is private at run time too, so it can't be printed by accident. */
export class ApiKey {
  readonly #text: string;

  constructor(text: string) {
    const trimmed = text.trim();
    // `fetch` puts a header it can't send in its error, so check it here.
    if (!/^[\x21-\x7e]+$/.test(trimmed)) {
      throw new Error("the API key is empty, or has characters no key has");
    }
    this.#text = trimmed;
  }

  header(): string {
    return this.#text;
  }
}

/** Only the live address takes a key, so a key can't go anywhere else. */
export type Address =
  | { readonly source: "live"; readonly base: string; readonly key: ApiKey }
  | { readonly source: "mock"; readonly base: string };

export class Http implements Port {
  readonly source: Source;
  readonly startedUnix = nowUnix();
  readonly #started = performance.now();
  readonly #address: Address;
  readonly #oneRequestMs: number;

  constructor(address: Address, oneRequestMs = ONE_REQUEST_MS) {
    if (address.source === "live" && !address.base.startsWith("https://")) {
      throw new Error("the live address must start with https://");
    }
    this.source = address.source;
    this.#address = address;
    this.#oneRequestMs = oneRequestMs;
  }

  elapsedMs(): number {
    return Math.floor(performance.now() - this.#started);
  }

  async wait(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  fetchPage(page: number, limit: number): Promise<Sent> {
    return this.#send(`/patients?page=${page}&limit=${limit}`, {});
  }

  /** Sends once. Whatever happens, `outcomeOf` says what it means. */
  async submit(confirmed: Confirmed): Promise<Sent> {
    if (confirmed.source !== this.source) {
      return err({ kind: "our_side", detail: "not sent: the wrong address" });
    }
    return this.#send("/submit-assessment", {
      method: "POST",
      body: confirmed.body,
    });
  }

  async #send(path: string, init: RequestInit): Promise<Sent> {
    const address = this.#address;
    let status: number | null = null;
    try {
      const response = await fetch(address.base.replace(/\/+$/, "") + path, {
        ...init,
        headers: {
          "content-type": "application/json",
          "x-api-key":
            address.source === "live" ? address.key.header() : "mock",
        },
        // A redirect would take the key somewhere else.
        redirect: "manual",
        signal: AbortSignal.timeout(this.#oneRequestMs),
      });
      status = response.status;
      const body = await readBody(response);
      if (body === null) return err({ kind: "too_big", detail: status });
      const retryAfter = response.headers.get("retry-after");
      return ok({ status, retryAfter, atUnix: nowUnix(), body });
    } catch (error) {
      return err(whyNoReply(error, status));
    }
  }
}

/** `null` when it is larger than we accept. */
async function readBody(response: Response): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > LARGEST_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function whyNoReply(error: unknown, status: number | null): NoReply {
  if (error instanceof Error && error.name === "TimeoutError") {
    return { kind: "timeout" };
  }
  if (status !== null) return { kind: "cut_off", detail: status };
  // `fetch` says only "fetch failed"; the reason is in the cause.
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  return { kind: "no_connection", detail: String(cause) };
}

function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}
