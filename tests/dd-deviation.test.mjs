// unclear -> DD with the user's ok. The deviation is in dd-plan.json; grade C only when it touches the tested rule
// (a C1-C3 cap or an assumed core field touches it, a C4-C9 cap does not); page 1 names it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startedCase, unclear, readJson, writeJson, graded, STRONG } from "./dd-helpers.mjs";

const cases = [
  { name: "C3 cap (expiry calendar)", caps: [{ id: "C3", reason: "maxYearDteMismatchShare" }], assumed: [], touches: true },
  { name: "C1 cap, assumed core field dte", caps: [{ id: "C1", reason: "assumedCoreFields" }], assumed: ["dte"], touches: true },
  { name: "C2 cap (sample)", caps: [{ id: "C2", reason: "entries" }], assumed: [], touches: true },
  { name: "C4 cap only (statistic, the DD tests it)", caps: [{ id: "C4", reason: "ciLow" }], assumed: [], touches: false },
  { name: "C7 cap only", caps: [{ id: "C7", reason: "cost2xKeepShare" }], assumed: [], touches: false },
];

for (const k of cases) {
  test(`${k.name}: deviation in dd-plan.json, touchesRule ${k.touches}, page 1 names it`, () => {
    const id = k.caps[0].id;
    const c = startedCase(unclear(k.caps, k.assumed), `yes, run the DD despite ${id}`);
    assert.equal(c.st.code, 0, c.st.text);
    assert.equal(c.pl.code, 0, c.pl.text);
    const dev = readJson(join(c.dd, "dd-plan.json")).deviations;
    assert.ok(Array.isArray(dev) && dev.length === 1, "one deviation in dd-plan.json");
    assert.equal(dev[0].check, id);
    assert.ok(dev[0].reason, "why");
    assert.equal(dev[0].touchesRule, k.touches);
    // Audited record and strong results: without R3 nothing caps below A.
    const { g, grade, page1 } = graded(c, { trackRecord: "audited", res: STRONG() });
    assert.equal(g.code, 0, g.text);
    if (k.touches) {
      assert.equal(grade.grade, "C");
      assert.ok(grade.caps.some((x) => x.id === "triageDeviation"), "deviation cap listed");
    } else {
      assert.notEqual(grade.grade, "C");
      assert.ok(!grade.caps.some((x) => x.id === "triageDeviation"), "no cap for a side issue");
    }
    assert.match(page1, new RegExp(`\\b${id}\\b`), "page 1 names the deviation");
  });
}

test("the grade reads touchesRule from dd-plan.json, not from a later start.json", () => {
  const c = startedCase(unclear([{ id: "C3", reason: "maxYearDteMismatchShare" }]), "yes, run the DD despite C3");
  const s = readJson(join(c.dd, "start.json"));
  s.deviations = [];
  // A start.json rewritten after the plan must not drop the frozen deviation.
  writeJson(join(c.dd, "start.json"), s);
  const { grade } = graded(c, { trackRecord: "audited", res: STRONG() });
  assert.equal(grade?.grade, "C");
});
