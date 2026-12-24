// A fill at the mid of a wide or jumping quote is flagged per leg; an exit at expiry names the settled leg. audit_fills
// applies the rule; the grade lists the tool's flags leg by leg and reports the settled legs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { cli, readJson, writeJson, startedCase, STRONG, openResults } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";

const gradeAudit = (sample) => {
  const c = startedCase();
  const res = STRONG();
  res.step3 = { fillAudit: toolAudit(sample) };
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 });
  openResults(c, res);
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  return { g, grade: g.code === 0 ? readJson(join(c.dd, "grade.json")) : null };
};
const JUMP = () => toolTrade("bestDay", { dateOpened: "2021-03-05", dateClosed: "2021-03-12", artifacts: [{ at: "exit", leg: "BACK", why: ["mid moved 25.0% against the minute before"] }] });
const BLOWOUT = () => toolTrade("bestDay", { dateOpened: "2023-06-02", dateClosed: "2023-06-26", artifacts: [
  { at: "exit", leg: "FRONT", why: ["width 300.00 is 150.0% of the mid 200.00", "mid moved 350.0% against the minute before"] },
  { at: "exit", leg: "BACK", why: ["width 1200.00 is 171.4% of the mid 700.00", "mid moved 700.0% against the minute before"] }] });
const CLEAN = () => toolTrade(["random", "worstDay"], { dateOpened: "2020-02-07", dateClosed: "2020-03-13" });
const EXPIRY = (value) => toolTrade("worstDay", { dateOpened: "2022-04-01", dateClosed: "2022-06-17", settledAtExit: { leg: "FRONT", expiry: "2022-06-17", value } });

test("the tool's flags are listed leg by leg on page 1; the clean trade is not", () => {
  const { g, grade } = gradeAudit([JUMP(), BLOWOUT(), CLEAN()]);
  assert.equal(g.code, 0, g.text);
  const by = (d) => grade.fillArtifacts.filter((x) => x.dateOpened === d);
  assert.deepEqual(by("2021-03-05").map((x) => [x.at, x.why]), [["exit", ["BACK mid moved 25.0% against the minute before"]]]);
  assert.deepEqual(by("2023-06-02").flatMap((x) => x.why), ["FRONT width 300.00 is 150.0% of the mid 200.00", "FRONT mid moved 350.0% against the minute before",
    "BACK width 1200.00 is 171.4% of the mid 700.00", "BACK mid moved 700.0% against the minute before"]);
  assert.deepEqual(by("2020-02-07"), []);
  assert.ok(!grade.reported.some((r) => r.startsWith("fill artifact")));
});

test("an exit at expiry names the settled leg and its value, or says it is unknown", () => {
  const { g, grade } = gradeAudit([JUMP(), EXPIRY(380.5)]);
  assert.equal(g.code, 0, g.text);
  assert.ok(grade.reported.includes("fill audit 2022-04-01 to 2022-06-17: exit at expiry, FRONT settled at 380.5; audited the other legs' sale only"));
  const nv = gradeAudit([JUMP(), EXPIRY(null)]);
  assert.ok(nv.grade.reported.includes("fill audit 2022-04-01 to 2022-06-17: exit at expiry, FRONT settled at an unknown value; the other legs' quote checked, their sale not compared"));
});

test("an agent's own artifact flag beside the tool's is ignored: the tool's per-trade artifacts decide", () => {
  const flagged = gradeAudit([{ ...JUMP(), artifact: false }, { ...CLEAN(), artifact: true }]);
  assert.equal(flagged.g.code, 0, flagged.g.text);
  assert.equal(flagged.grade.fillArtifacts.length, 1);
});
