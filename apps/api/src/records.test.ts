import assert from "node:assert/strict";
import { test } from "node:test";
import { isRecordKey } from "./records.ts";

test("record keys support the seed names and enforce length and alphabet", () => {
  assert.equal(isRecordKey("sample-return"), true);
  assert.equal(isRecordKey("a".repeat(64)), true);
  for (const invalid of ["", "a".repeat(65), "Sample", "1sample", "a_b"]) {
    assert.equal(isRecordKey(invalid), false);
  }
});
