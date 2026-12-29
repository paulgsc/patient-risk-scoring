/**
 * One measurement. "Not there", "there but not a measurement" and "a
 * measurement" are three different things, and none can pass for another.
 */

declare const brand: unique symbol;
type Branded<T, Name extends string> = T & { readonly [brand]: Name };

/** Neither NaN nor infinite. */
type Finite = number;
/** Degrees Fahrenheit. */
export type Temperature = Branded<Finite, "Temperature">;
/** Years. */
export type Age = Branded<Finite, "Age">;
/** Both halves or nothing. */
export type BloodPressure = Branded<
  { readonly systolic: Finite; readonly diastolic: Finite },
  "BloodPressure"
>;

export type Reading<T> =
  | { readonly kind: "valid"; readonly value: T }
  /** Absent, null or empty. */
  | { readonly kind: "missing" }
  /** What was sent, kept so a person can check it. */
  | { readonly kind: "malformed"; readonly raw: string };

/**
 * Digits, an optional sign, an optional fraction. `Number` alone would take
 * "" as 0 and "1e2" as 100, and `parseFloat` would take "99.6F".
 */
function parseNumber(text: string): Finite | null {
  const trimmed = text.trim();
  if (!/^[+-]?[0-9]+(\.[0-9]+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** "120/80", with spaces allowed around either number. */
export function parseBloodPressure(text: string): BloodPressure | null {
  const halves = text.split("/");
  if (halves.length !== 2) return null;
  const [systolic, diastolic] = halves.map(parseNumber);
  if (systolic == null || diastolic == null) return null;
  return { systolic, diastolic } as BloodPressure;
}

export const parseTemperature = (text: string) =>
  parseNumber(text) as Temperature | null;

export const parseAge = (text: string) => parseNumber(text) as Age | null;

/**
 * Reads what was sent for one measurement. A list or an object gives "nested":
 * the reply has a shape we don't know, which says nothing about the patient.
 */
export function readReading<T extends Temperature | Age | BloodPressure>(
  sent: unknown,
  parse: (text: string) => T | null,
  takesNumbers: boolean,
): Reading<T> | "nested" {
  if (sent === undefined || sent === null) return { kind: "missing" };
  if (typeof sent === "object") return "nested";
  if (typeof sent === "string" && sent.trim() === "") {
    return { kind: "missing" };
  }
  if (typeof sent === "number" && takesNumbers && Number.isFinite(sent)) {
    return { kind: "valid", value: sent as T };
  }
  const value = typeof sent === "string" ? parse(sent) : null;
  return value === null
    ? { kind: "malformed", raw: String(sent) }
    : { kind: "valid", value };
}

export type AnyReading = Reading<Temperature | Age | BloodPressure>;

export const showBloodPressure = (reading: BloodPressure) =>
  `${reading.systolic}/${reading.diastolic}`;

/** As a person sees it. Two readings are the same exactly when this is. */
export function showReading(reading: AnyReading): string {
  switch (reading.kind) {
    case "valid":
      return typeof reading.value === "number"
        ? String(reading.value)
        : showBloodPressure(reading.value);
    case "missing":
      return "missing";
    case "malformed":
      return JSON.stringify(reading.raw);
  }
}
