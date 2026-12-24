// The skill rates evidence and gives no advice: page 1 says so, and no text it prints tells anyone to trade.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { graded, readJson, skill, startedCase, STRONG } from "./dd-helpers.mjs";

test("page 1 carries the not-advice line under the verdict", () => {
  const { page1 } = graded(startedCase(), { res: STRONG() });
  assert.match(page1, /^# Due diligence: .*\n\n\*\*Not advice:\*\* .*no recommendation to buy, sell or hold/);
});

test("no verdict word is a trading rating and no script tells the user to trade", () => {
  for (const v of Object.values(readJson(join(skill, "thresholds.json")).steps["6"].verdicts)) assert.doesNotMatch(v.verdict, /buy|sell|hold|watch|conditional/i);
  for (const f of ["dd-grade.mjs", "dd-run-request.mjs"]) assert.doesNotMatch(readFileSync(join(skill, "scripts", f), "utf8"), /trade (it|the naive|this|the index)/i);
});
