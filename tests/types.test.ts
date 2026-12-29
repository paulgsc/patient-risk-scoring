/**
 * What must not compile. `npm run typecheck` fails if one of these does, since
 * its `@ts-expect-error` is then unused.
 */
import { it } from "vitest";
import type { CompleteDataset } from "../src/collect.ts";
import type { BloodPressure } from "../src/reading.ts";
import { makeReport, type Report } from "../src/report.ts";
import { scoreAge, scoreBloodPressure } from "../src/score.ts";
import { makeTicket, type Confirmed, type Ticket } from "../src/ticket.ts";

const run = { source: "live", startedUnix: 0, reads: 1 } as const;

it("half a list can't become a report, nor a report skip a stage", () => {
  // @ts-expect-error only `collect` makes a complete dataset
  const whole: CompleteDataset = { ...run, patients: [] };
  // @ts-expect-error a report needs a complete dataset
  void (() => makeReport({ ...run, patients: [] }));
  const lists = {
    data_quality_issues: [],
    fever_patients: [],
    high_risk_patients: [],
  };
  const parts = { ...run, lists, rows: [], looks: [], invalid: [] };
  // @ts-expect-error only `makeReport` makes a report
  const report: Report = parts;
  // @ts-expect-error only `makeTicket` makes a ticket
  const ticket: Ticket = { source: "live", body: "", digest: "" };
  // @ts-expect-error only `confirm` makes a confirmed one
  const confirmed: Confirmed = { source: "live", body: "" };
  // @ts-expect-error a ticket needs a report
  void (() => makeTicket(parts));
  void [whole, report, ticket, confirmed];
});

it("a number that wasn't read as an age can't be scored as one", () => {
  // @ts-expect-error a plain number is not an age
  void (() => scoreAge(40));
  // @ts-expect-error only the parser makes a blood pressure
  const reading: BloodPressure = { systolic: 120, diastolic: 80 };
  void (() => scoreBloodPressure(reading));
});
