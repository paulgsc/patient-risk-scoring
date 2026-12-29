/**
 * One patient's record, read strictly: a field we don't know, or a nested
 * reading, is a shape we don't know, never a missing reading.
 */
import {
  parseAge,
  parseBloodPressure,
  parseTemperature,
  readReading,
  type Age,
  type BloodPressure,
  type Reading,
  type Temperature,
} from "./reading.ts";
import { err, ok, type Result } from "./result.ts";

/** The three that score, in alphabetical order. */
export const FIELDS = ["age", "blood_pressure", "temperature"] as const;
export type Field = (typeof FIELDS)[number];

/** The other fields the brief shows. They don't score. */
const UNSCORED = [
  "patient_id",
  "name",
  "gender",
  "visit_date",
  "diagnosis",
  "medications",
];

export interface PatientRecord {
  /** Exactly as sent, since that is what goes back to the API. */
  readonly id: string;
  readonly blood_pressure: Reading<BloodPressure>;
  readonly temperature: Reading<Temperature>;
  readonly age: Reading<Age>;
  /** Numbers that came as text, such as "98.6". Used, and shown. */
  readonly asText: readonly Field[];
}

/** A reply, or part of one, that isn't in a form we know. Kept raw. */
export interface UnknownShape {
  readonly what: string;
  readonly raw: string;
}

export const unknownShape = (what: string, raw: unknown) =>
  err<UnknownShape>({ what, raw: JSON.stringify(raw) });

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `alsoKnown`: names a person has looked at and said don't score. */
export function readRecord(
  sent: unknown,
  alsoKnown: readonly string[],
): Result<PatientRecord, UnknownShape> {
  if (!isObject(sent)) return unknownShape("a record is not an object", sent);
  const id = sent["patient_id"];
  if (typeof id !== "string" || id.trim() === "") {
    return unknownShape("a record has no usable patient_id", sent);
  }
  const known: readonly string[] = [...FIELDS, ...UNSCORED, ...alsoKnown];
  const stranger = Object.keys(sent).find((name) => !known.includes(name));
  if (stranger !== undefined) {
    return unknownShape(
      `a record has a field we don't know: ${stranger}`,
      sent,
    );
  }

  const blood_pressure = readReading(
    sent["blood_pressure"],
    parseBloodPressure,
    false,
  );
  if (blood_pressure === "nested") {
    return unknownShape("blood_pressure is nested", sent);
  }
  const temperature = readReading(sent["temperature"], parseTemperature, true);
  if (temperature === "nested") {
    return unknownShape("temperature is nested", sent);
  }
  const age = readReading(sent["age"], parseAge, true);
  if (age === "nested") return unknownShape("age is nested", sent);

  const numbers = { age, temperature };
  const asText = (["age", "temperature"] as const).filter(
    (field) =>
      numbers[field].kind === "valid" && typeof sent[field] === "string",
  );
  return ok({ id, blood_pressure, temperature, age, asText });
}
