/**
 * The one door to the outside, and the loop that carries out what the core
 * decides. Live, replay and mock differ only in the `Port` they pass.
 */
import { readAnswer, type Sent } from "./answer.ts";
import {
  begin,
  step,
  type CompleteDataset,
  type Source,
  type Stop,
} from "./collect.ts";
import { err, ok, type Result } from "./result.ts";
import type { Policy } from "./retry.ts";

export interface Port {
  readonly source: Source;
  readonly startedUnix: number;
  /** Since the run began. A mock's clock moves only when told to wait. */
  elapsedMs(): number;
  wait(ms: number): Promise<void>;
  /** Never rejects: a failure is a `NoReply`. */
  fetchPage(page: number, limit: number): Promise<Sent>;
}

export async function collect(
  port: Port,
  policy: Policy,
): Promise<Result<CompleteDataset, Stop>> {
  let state = begin(port.source, port.startedUnix, policy);
  while (state.kind === "reading") {
    await port.wait(state.next.waitMs);
    const sent = await port.fetchPage(state.next.page, state.next.limit);
    const answer = readAnswer(sent, policy.alsoKnown);
    state = step(state, answer, port.elapsedMs(), policy);
  }
  return state.kind === "complete" ? ok(state.whole) : err(state.stop);
}
