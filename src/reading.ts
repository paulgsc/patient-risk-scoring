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
function parseBloodPressure(text: string): BloodPressure | null {
  const halves = text.split("/");
  if (halves.length !== 2) return null;
  const [systolic, diastolic] = halves.map(parseNumber);
  if (systolic == null || diastolic == null) return null;
  return { systolic, diastolic } as BloodPressure;
}

/** Text and numbers, each made into one kind of measurement. */
export interface Reader<T> {
  readonly fromText: (text: string) => T | null;
  readonly fromNumber: (sent: Finite) => T | null;
}

export const BLOOD_PRESSURE: Reader<BloodPressure> = {
  fromText: parseBloodPressure,
  // One number can't be both halves.
  fromNumber: () => null,
};

export const TEMPERATURE: Reader<Temperature> = {
  fromText: (text) => parseNumber(text) as Temperature | null,
  fromNumber: (sent) => sent as Temperature,
};

export const AGE: Reader<Age> = {
  fromText: (text) => parseNumber(text) as Age | null,
  fromNumber: (sent) => sent as Age,
};

/**
 * Reads what was sent for one measurement. A list or an object gives "nested":
 * the reply has a shape we don't know, which says nothing about the patient.
 */
export function readReading<T>(
  sent: unknown,
  read: Reader<T>,
): Reading<T> | "nested" {
  if (sent === undefined || sent === null) return { kind: "missing" };
  if (typeof sent === "object") return "nested";
  if (typeof sent === "string" && sent.trim() === "") {
    return { kind: "missing" };
  }
  let value: T | null = null;
  if (typeof sent === "string") value = read.fromText(sent);
  else if (typeof sent === "number" && Number.isFinite(sent)) {
    value = read.fromNumber(sent);
  }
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
