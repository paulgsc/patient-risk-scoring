/** The commands. Only `--live` reaches the real API. */
import { parseArgs } from "node:util";
import type { Source } from "./collect.ts";
import { showStop } from "./collect.ts";
import { markSubmitted, SavedPort, saveOutcome, SavingPort } from "./folder.ts";
import { ApiKey, Http, type Address } from "./http.ts";
import { serve, World } from "./mock.ts";
import { collect, type Port } from "./port.ts";
import {
  canonicalJson,
  makeReport,
  showReport,
  type Report,
} from "./report.ts";
import { DEFAULT_POLICY, type Policy } from "./retry.ts";
import {
  confirm,
  makeTicket,
  outcomeOf,
  showNotConfirmed,
  showOutcome,
} from "./ticket.ts";

const USAGE = `Usage: npm run cli -- <command> <folder> [options]

  mock <folder> [--seed <n>]      read our own unreliable API, on this machine
  collect <folder> --live         read the real API into a new folder, and report
  replay <folder>                 report again from a saved folder; no network
  scores <folder>                 the lists and every score, as JSON
  submit <folder> --confirm <digest> [--live]
                                  submit a saved folder's lists, once

  --also-known <name>             a field you have looked at that doesn't score`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    live: { type: "boolean", default: false },
    seed: { type: "string", default: "4" },
    confirm: { type: "string" },
    "also-known": { type: "string", multiple: true, default: [] },
  },
});

/** From the environment, never from an argument. */
function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const live = (): Address => ({
  source: "live",
  base: setting("ASSESSMENT_API_URL"),
  key: new ApiKey(setting("ASSESSMENT_API_KEY")),
});

const mock = async (seed: number): Promise<Address> => ({
  source: "mock",
  base: await serve(World.fromSeed(seed)),
});

async function report(port: Port, policy: Policy): Promise<Report> {
  const whole = await collect(port, policy);
  if (!whole.ok) throw new Error(showStop(whole.error));
  return makeReport(whole.value);
}

const show = (made: Report) =>
  console.log(`${showReport(made)}\nDigest: ${makeTicket(made).digest}`);

async function submit(folder: string, typed: string, policy: Policy) {
  const made = await report(await SavedPort.open(folder), policy);
  show(made);
  const to: Source = values.live ? "live" : "mock";
  const confirmed = confirm(makeTicket(made), to, typed);
  if (!confirmed.ok) throw new Error(showNotConfirmed(confirmed.error));
  const http = new Http(values.live ? live() : await mock(1));
  try {
    await markSubmitted(folder, confirmed.value.body);
  } catch (error) {
    throw new Error(
      `not sent: this folder may have been submitted already (${String(error)})`,
    );
  }
  const told = showOutcome(outcomeOf(await http.submit(confirmed.value)));
  console.log(told);
  await saveOutcome(folder, told);
}

async function run(): Promise<void> {
  const [command, folder, ...extra] = positionals;
  if (!command || !folder || extra.length > 0) throw new Error(USAGE);
  const policy = { ...DEFAULT_POLICY, alsoKnown: values["also-known"] };
  switch (command) {
    case "mock": {
      const seed = Number(values.seed);
      if (!Number.isSafeInteger(seed) || seed < 0) {
        throw new Error("--seed takes a whole number");
      }
      const port = await SavingPort.create(new Http(await mock(seed)), folder);
      const quick = { firstWaitMs: 1, longestWaitMs: 1, pauseMs: 0 };
      show(await report(port, { ...policy, ...quick }));
      return;
    }
    case "collect": {
      if (!values.live) {
        throw new Error("this reads the real API; add --live if you mean it");
      }
      show(
        await report(await SavingPort.create(new Http(live()), folder), policy),
      );
      return;
    }
    case "replay":
      show(await report(await SavedPort.open(folder), policy));
      return;
    case "scores": {
      const made = await report(await SavedPort.open(folder), policy);
      console.log(canonicalJson(made));
      return;
    }
    case "submit":
      if (!values.confirm)
        throw new Error("--confirm needs the report's digest");
      return submit(folder, values.confirm, policy);
    default:
      throw new Error(USAGE);
  }
}

try {
  await run();
} catch (error) {
  console.error(
    `Stopped: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
}
