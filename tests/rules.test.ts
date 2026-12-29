/** The brief's rules, and what we chose where the brief leaves a gap. */
import { expect, it } from "vitest";
import { World, type Json } from "../src/mock.ts";
import { collect } from "../src/port.ts";
import { canonicalJson, makeReport, showLook } from "../src/report.ts";
import { DEFAULT_POLICY } from "../src/retry.ts";

const WELL = {
  patient_id: "P1",
  blood_pressure: "110/70",
  temperature: 98.6,
  age: 30,
};

/** Runs these records through everything, from the wire to the report. */
async function report(...patients: Json[]) {
  const whole = await collect(World.with(patients), DEFAULT_POLICY);
  if (!whole.ok) throw new Error(whole.error.kind);
  return makeReport(whole.value);
}

/** One patient whose other readings are well and score 0. */
const one = (field: string, sent: unknown) =>
  report({ ...WELL, [field]: sent });

/** What sending this one value leads to. */
async function result(field: string, sent: unknown) {
  const { rows, lists, looks } = await one(field, sent);
  return {
    score: rows[0]?.total,
    invalid: rows[0]?.invalid,
    issues: lists.data_quality_issues.length,
    fever: lists.fever_patients.length === 1,
    // Less the one about the number of patients.
    looks: looks.filter((look) => look.kind !== "count").map(showLook),
  };
}

it.each([
  ["119/79", 0],
  ["120/79", 1],
  ["129/79", 1],
  ["130/79", 2],
  ["139/79", 2],
  ["140/79", 3],
  ["119/80", 2],
  ["119/89", 2],
  ["119/90", 3],
])("blood pressure at a boundary: %s scores %i", async (sent, score) => {
  expect(await result("blood_pressure", sent)).toMatchObject({
    score,
    issues: 0,
  });
});

it.each([
  ["125/85", 2],
  ["125/95", 3],
  ["145/70", 3],
  ["145/85", 3],
  ["135/92", 3],
  ["110/85", 2],
])(
  "blood pressure in two stages takes the higher: %s scores %i",
  async (sent, score) => {
    expect(await result("blood_pressure", sent)).toMatchObject({
      score,
      issues: 0,
    });
  },
);

it.each([
  [98.6, 0, false],
  [99.5, 0, false],
  [99.6, 1, true],
  [100.9, 1, true],
  [101, 2, true],
  [104, 2, true],
])(
  "temperature at a boundary: %f scores %i, fever %s",
  async (sent, score, fever) => {
    expect(await result("temperature", sent)).toMatchObject({
      score,
      fever,
      issues: 0,
    });
  },
);

it.each([
  [39, 0],
  [40, 1],
  [65, 1],
  [66, 2],
])("age at a boundary: %i scores %i", async (sent, score) => {
  expect(await result("age", sent)).toMatchObject({ score, issues: 0 });
});

it("high risk starts at 4", async () => {
  const { lists } = await report(
    {
      patient_id: "three",
      blood_pressure: "140/70",
      temperature: 98.6,
      age: 30,
    },
    {
      patient_id: "four",
      blood_pressure: "140/70",
      temperature: 98.6,
      age: 40,
    },
    {
      patient_id: "seven",
      blood_pressure: "140/90",
      temperature: 101,
      age: 66,
    },
  );
  expect(lists.high_risk_patients).toEqual(["four", "seven"]);
});

const NOTHING = [null, "", "  "];

it.each([
  ["blood_pressure", ["150/", "/90", "INVALID", "N/A", ...NOTHING]],
  ["temperature", ["TEMP_ERROR", "invalid", ...NOTHING]],
  ["age", ["fifty-three", "unknown", ...NOTHING]],
])(
  "the brief's invalid %s values score 0 and are reported",
  async (field, values) => {
    for (const sent of values) {
      expect(await result(field, sent), String(sent)).toMatchObject({
        score: 0,
        invalid: [field],
        issues: 1,
      });
    }
  },
);

it.each(["blood_pressure", "temperature", "age"])(
  "an absent %s scores 0 and is reported, and the other two still count",
  async (field) => {
    const patient: Json = {
      patient_id: "P1",
      blood_pressure: "150/95",
      temperature: 102,
      age: 70,
    };
    delete patient[field];
    const { rows, lists } = await report(patient);
    expect(rows[0]?.invalid).toEqual([field]);
    expect(lists.data_quality_issues).toEqual(["P1"]);
    expect(lists.high_risk_patients).toEqual(["P1"]);
  },
);

it.each([
  ["blood_pressure", [120, "120", "120/80/60", "120-80", true]],
  ["temperature", ["99.6F", "1e2", "NaN", "99,6", false]],
  ["age", ["45 years", "4 5", "Infinity", "0x20"]],
])("gap: other odd %s values are invalid too", async (field, values) => {
  for (const sent of values) {
    expect(await result(field, sent), String(sent)).toMatchObject({
      score: 0,
      issues: 1,
    });
  }
});

it.each([
  [99.55, 0, false],
  [100.95, 1, true],
])(
  "gap: %f, between two temperature bands, takes the lower and is shown",
  async (sent, score, fever) => {
    expect(await result("temperature", sent)).toMatchObject({
      score,
      fever,
      looks: [
        `P1 temperature ${sent} is between two bands; the lower one is used`,
      ],
    });
  },
);

it.each([
  ["temperature", "98.6", 0],
  ["temperature", " 101.0 ", 2],
  ["age", "45", 1],
])(
  "gap: a %s sent as text (%j) counts and is shown",
  async (field, sent, score) => {
    expect(await result(field, sent)).toMatchObject({
      score,
      issues: 0,
      looks: [`P1 ${field} came as text, and is used as a number`],
    });
  },
);

it.each([
  ["blood_pressure", "119.5/79.5", 0],
  ["blood_pressure", "129.9/70", 1],
  ["age", 39.5, 0],
  ["age", 65.5, 2],
])(
  "gap: decimals in %s (%s) are used and shown",
  async (field, sent, score) => {
    expect(await result(field, sent)).toMatchObject({
      score,
      issues: 0,
      looks: [`P1 ${field} ${sent} has decimals`],
    });
  },
);

it.each([
  ["age", 700, 2],
  ["age", -5, 0],
  ["temperature", 38.6, 0],
  ["temperature", 89.9, 0],
  ["temperature", 110.1, 2],
  ["age", 121, 2],
  ["temperature", 986, 2],
  ["blood_pressure", "900/70", 3],
])(
  "gap: an impossible %s (%s) follows the rules and is shown",
  async (field, sent, score) => {
    expect(await result(field, sent)).toMatchObject({
      score,
      issues: 0,
      looks: [`P1 ${field} ${sent} is hard to believe`],
    });
  },
);

it("gap: a reversed blood pressure follows the rules and is shown", async () => {
  expect(await result("blood_pressure", "92/145")).toMatchObject({
    score: 3,
    looks: ["P1 blood_pressure 92/145 may be the wrong way round"],
  });
});

it("gap: IDs that differ by case or spaces are both kept and shown", async () => {
  const sick = { ...WELL, blood_pressure: "150/95", age: 70 };
  const { lists, looks } = await report(
    { ...sick, patient_id: "P001 " },
    { ...sick, patient_id: "p001" },
  );
  expect(lists.high_risk_patients).toEqual(["P001 ", "p001"]);
  expect(looks).toContainEqual({ kind: "alike_ids", ids: ["P001 ", "p001"] });
});

it("gap: far from 50 patients is shown", async () => {
  expect((await report(WELL)).looks).toContainEqual({
    kind: "count",
    count: 1,
  });
});

it("the JSON for comparing with another program is exactly this", async () => {
  const made = await report(
    { patient_id: "B", blood_pressure: "150/", temperature: "99.6", age: 66 },
    { patient_id: "A", blood_pressure: "140/90", temperature: 98.6, age: 40 },
  );
  expect(canonicalJson(made)).toBe(
    '{"data_quality_issues":["B"],"fever_patients":["B"],"high_risk_patients":["A"],"patients":[' +
      '{"age":1,"blood_pressure":3,"invalid":[],"patient_id":"A","temperature":0,"total":4},' +
      '{"age":2,"blood_pressure":0,"invalid":["blood_pressure"],"patient_id":"B","temperature":1,"total":3}]}',
  );
});
