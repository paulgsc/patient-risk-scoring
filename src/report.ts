/**
 * The three lists, each patient's scores, and what a person should look at
 * before submitting. Made only from a `CompleteDataset`.
 */
import type { CompleteDataset, Settled, Source } from "./collect.ts";
import {
  showBloodPressure,
  showReading,
  type BloodPressure,
} from "./reading.ts";
import { FIELDS, type Field } from "./record.ts";
import {
  FEVER_FROM,
  HIGH_FEVER_FROM,
  HIGH_RISK_FROM,
  scoreAge,
  scoreBloodPressure,
  scoreOf,
  scoreTemperature,
} from "./score.ts";

/** What gets submitted. The names are the brief's. */
export interface Lists {
  readonly data_quality_issues: readonly string[];
  readonly fever_patients: readonly string[];
  readonly high_risk_patients: readonly string[];
}

export interface Row {
  readonly age: number;
  readonly blood_pressure: number;
  readonly invalid: readonly Field[];
  readonly patient_id: string;
  readonly temperature: number;
  readonly total: number;
}

/** Scored by the rules as it stands, and shown because it may not be right. */
export type Look =
  /** The brief says about 50. */
  | { readonly kind: "count"; readonly count: number }
  /** The brief's bands leave 99.5 to 99.6 and 100.9 to 101.0 open. */
  | {
      readonly kind: "between_bands";
      readonly id: string;
      readonly degrees: number;
    }
  /** Outside what a living person has. */
  | FieldLook<"hard_to_believe">
  | { readonly kind: "reversed"; readonly id: string; readonly value: string }
  | FieldLook<"decimals">
  | {
      readonly kind: "number_as_text" | "sometimes_missing";
      readonly id: string;
      readonly field: Field;
    }
  | { readonly kind: "alike_ids"; readonly ids: readonly string[] };

interface FieldLook<Kind extends string> {
  readonly kind: Kind;
  readonly id: string;
  readonly field: Field;
  readonly value: string;
}

declare const reported: unique symbol;

export interface Report {
  readonly source: Source;
  readonly startedUnix: number;
  readonly reads: number;
  readonly lists: Lists;
  readonly rows: readonly Row[];
  readonly looks: readonly Look[];
  /** What was sent for each invalid reading. */
  readonly invalid: readonly string[];
  readonly [reported]: true;
}

export function makeReport(whole: CompleteDataset): Report {
  const { source, startedUnix, reads, patients } = whole;
  const rows = patients.map(rowOf);
  const idsWhere = (keep: (row: Row) => boolean) =>
    rows.filter(keep).map((row) => row.patient_id);
  const made: Omit<Report, typeof reported> = {
    source,
    startedUnix,
    reads,
    lists: {
      data_quality_issues: idsWhere((row) => row.invalid.length > 0),
      fever_patients: patients.filter(hasFever).map(({ record }) => record.id),
      high_risk_patients: idsWhere((row) => row.total >= HIGH_RISK_FROM),
    },
    rows,
    looks: looksIn(patients),
    invalid: patients.flatMap(({ record }) =>
      FIELDS.filter((field) => record[field].kind !== "valid").map(
        (field) => `${record.id} ${field}: ${showReading(record[field])}`,
      ),
    ),
  };
  return made as Report;
}

const hasFever = ({ record: { temperature } }: Settled) =>
  temperature.kind === "valid" && temperature.value >= FEVER_FROM;

function rowOf({ record }: Settled): Row {
  const age = scoreOf(record.age, scoreAge);
  const blood_pressure = scoreOf(record.blood_pressure, scoreBloodPressure);
  const temperature = scoreOf(record.temperature, scoreTemperature);
  return {
    age,
    blood_pressure,
    invalid: FIELDS.filter((field) => record[field].kind !== "valid"),
    patient_id: record.id,
    temperature,
    total: age + blood_pressure + temperature,
  };
}

const isWithin = (value: number, low: number, high: number) =>
  value >= low && value <= high;

function looksIn(patients: readonly Settled[]): readonly Look[] {
  const found: Look[] = [];
  if (!isWithin(patients.length, 40, 60)) {
    found.push({ kind: "count", count: patients.length });
  }
  const alike = new Map<string, string[]>();
  for (const { record, sometimesMissing } of patients) {
    const { id, temperature, age, blood_pressure, asText } = record;
    const simplified = id.trim().toLowerCase();
    alike.set(simplified, [...(alike.get(simplified) ?? []), id]);
    if (temperature.kind === "valid") {
      const degrees: number = temperature.value;
      const value = String(degrees);
      if (
        (degrees > 99.5 && degrees < FEVER_FROM) ||
        (degrees > 100.9 && degrees < HIGH_FEVER_FROM)
      ) {
        found.push({ kind: "between_bands", id, degrees });
      }
      if (!isWithin(degrees, 90, 110)) {
        found.push({
          kind: "hard_to_believe",
          id,
          field: "temperature",
          value,
        });
      }
    }
    if (age.kind === "valid") {
      const value = String(age.value);
      if (!isWithin(age.value, 0, 120)) {
        found.push({ kind: "hard_to_believe", id, field: "age", value });
      }
      if (!Number.isInteger(age.value)) {
        found.push({ kind: "decimals", id, field: "age", value });
      }
    }
    if (blood_pressure.kind === "valid") {
      found.push(...bloodPressureLooks(id, blood_pressure.value));
    }
    for (const field of asText) {
      found.push({ kind: "number_as_text", id, field });
    }
    for (const field of sometimesMissing) {
      found.push({ kind: "sometimes_missing", id, field });
    }
  }
  for (const [, ids] of [...alike].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (ids.length > 1) found.push({ kind: "alike_ids", ids });
  }
  return found;
}

function bloodPressureLooks(id: string, reading: BloodPressure): Look[] {
  const { systolic, diastolic } = reading;
  const field = "blood_pressure";
  const value = showBloodPressure(reading);
  const found: Look[] = [];
  if (systolic <= diastolic) found.push({ kind: "reversed", id, value });
  if (!isWithin(systolic, 60, 260) || !isWithin(diastolic, 30, 160)) {
    found.push({ kind: "hard_to_believe", id, field, value });
  }
  if (!Number.isInteger(systolic) || !Number.isInteger(diastolic)) {
    found.push({ kind: "decimals", id, field, value });
  }
  return found;
}

export function showLook(look: Look): string {
  switch (look.kind) {
    case "count":
      return `${look.count} patients, and the brief says about 50`;
    case "between_bands":
      return `${look.id} temperature ${look.degrees} is between two bands; the lower one is used`;
    case "hard_to_believe":
      return `${look.id} ${look.field} ${look.value} is hard to believe`;
    case "reversed":
      return `${look.id} blood_pressure ${look.value} may be the wrong way round`;
    case "decimals":
      return `${look.id} ${look.field} ${look.value} has decimals`;
    case "number_as_text":
      return `${look.id} ${look.field} came as text, and is used as a number`;
    case "sometimes_missing":
      return `${look.id} ${look.field} was missing in some reads; the value is used`;
    case "alike_ids": {
      const ids = look.ids.map((id) => JSON.stringify(id)).join(", ");
      return `these may be one patient: ${ids}`;
    }
  }
}

/**
 * The lists and every score, to compare with another program byte for byte.
 * The order here is the order in the JSON: names in alphabetical order,
 * patients in order of ID.
 */
export const canonicalJson = ({ lists, rows }: Report) =>
  JSON.stringify({ ...lists, patients: rows });

export function showReport(report: Report): string {
  const { lists, looks, invalid } = report;
  const from =
    report.source === "live" ? "the live API" : "our mock, not the live API";
  const list = (name: string, ids: readonly string[]) => [
    "",
    `${name} (${ids.length}):`,
    `  ${ids.join(" ")}`,
  ];
  return [
    `${report.rows.length} patients from ${from}, the same in ${report.reads} reads.`,
    ...list("High risk", lists.high_risk_patients),
    ...list("Fever", lists.fever_patients),
    ...list("Data quality issues", lists.data_quality_issues),
    "",
    "What was sent for each invalid reading:",
    ...invalid.map((line) => `  ${line}`),
    "",
    `Look at these before submitting (${looks.length}):`,
    ...looks.map((look) => `  ${showLook(look)}`),
    "",
  ].join("\n");
}
