import assert from "node:assert/strict";
import test from "node:test";
import { faDate, faDateLong, faTime } from "../src/lib/post-format";
import { postDateTimeInputToIso, toPostDateTimeInput } from "../src/lib/post-time";

test("publication input uses Tehran time regardless of the device timezone", () => {
  assert.equal(
    toPostDateTimeInput(new Date("2026-12-03T12:00:00.000Z")),
    "2026-12-03T15:30"
  );
  assert.equal(
    postDateTimeInputToIso("2026-12-03T15:30"),
    "2026-12-03T12:00:00.000Z"
  );
});

test("article date and time both roll over at Tehran midnight", () => {
  const date = new Date("2026-12-03T21:15:00.000Z");
  assert.equal(toPostDateTimeInput(date), "2026-12-04T00:45");
  assert.equal(faTime(date), "۰۰:۴۵");
  assert.equal(faDate(date), "۱۴۰۵/۹/۱۳");
  assert.equal(faDateLong(date), "۱۳ آذر ۱۴۰۵");
  assert.equal(postDateTimeInputToIso("2026-12-04T00:45"), date.toISOString());
});

test("editing a publication time preserves its UTC minute, including historical DST", () => {
  const cases = [
    ["2026-07-01T10:00:00.000Z", "2026-07-01T13:30"],
    ["2021-07-01T10:00:00.000Z", "2021-07-01T14:30"],
    ["2024-02-29T21:00:00.000Z", "2024-03-01T00:30"],
    ["2026-12-31T22:00:00.000Z", "2027-01-01T01:30"],
  ];
  for (const [iso, input] of cases) {
    assert.equal(toPostDateTimeInput(new Date(iso)), input);
    assert.equal(postDateTimeInputToIso(input), iso);
  }
});

test("invalid dates and nonexistent historical Tehran times are rejected", () => {
  for (const input of ["", "invalid", "2026-02-30T12:00", "2026-12-03T24:00", "2021-03-22T00:30"]) {
    assert.throws(() => postDateTimeInputToIso(input), RangeError);
  }
});
