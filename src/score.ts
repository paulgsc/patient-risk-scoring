/**
 * The brief's scoring rules. Each band begins at the brief's first number for
 * it, so a value in a gap (99.55, 100.95) stays in the band below.
 */
import type { Age, BloodPressure, Reading, Temperature } from "./reading.ts";

export const FEVER_FROM = 99.6;
export const HIGH_FEVER_FROM = 101;
export const HIGH_RISK_FROM = 4;

/** The higher stage of the two halves. */
export function scoreBloodPressure({
  systolic,
  diastolic,
}: BloodPressure): number {
  if (systolic >= 140 || diastolic >= 90) return 3;
  if (systolic >= 130 || diastolic >= 80) return 2;
  if (systolic >= 120) return 1;
  return 0;
}

export function scoreTemperature(degrees: Temperature): number {
  if (degrees >= HIGH_FEVER_FROM) return 2;
  if (degrees >= FEVER_FROM) return 1;
  return 0;
}

export function scoreAge(years: Age): number {
  if (years > 65) return 2;
  if (years >= 40) return 1;
  return 0;
}

/** An invalid or missing reading scores 0. */
export const scoreOf = <T>(reading: Reading<T>, score: (value: T) => number) =>
  reading.kind === "valid" ? score(reading.value) : 0;
