// Synthetic cases through the grade. Overfit winner: the DSR of the excess fails at the grid size, no plateau at the vendor
// cell -> Reject. Noise: no edge vs naive, PSR below the hurdle -> Reject. The P1 numbers themselves (PSR, DSR, MinTRL) are
// TradeBlocks' job and its own tests. Hurdle N = vendor trials + grid cells: 100 + 40 = 140.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startedCase, graded, results, p1 } from "./dd-helpers.mjs";

const GRADES = ["A", "B", "C"];
const atMostC = (g) => GRADES.indexOf(g) >= GRADES.indexOf("C");

// Raw returns look great and the excess passes PSR and DSR at N = 1, but not at N = 140; the vendor cell is a spike.
const overfit = (over = {}) => results({
  raw: p1({ psr: 0.999, dsr: { 1: 0.999, 10: 0.99, 100: 0.97, 140: 0.96, 1000: 0.9 } }),
  excess: p1({ psr: 0.97, dsr: { 1: 0.97, 10: 0.85, 100: 0.5, 140: 0.4, 1000: 0.1 }, breakEvenTrials: 3 }),
  plateau: "spike", pattern: "cliff", ...over,
});
// Zero-mean returns, raw and excess.
const noise = () => results({
  raw: p1({ psr: 0.55, sharpe: 0.003, dsr: { 1: 0.55, 10: 0.2, 100: 0.02, 140: 0.01, 1000: 0 }, minTrl: 90000 }),
  excess: p1({ psr: 0.48, sharpe: -0.001, dsr: { 1: 0.48, 10: 0.15, 100: 0.01, 140: 0.01, 1000: 0 }, minTrl: null }),
  plateau: "flat", pattern: "flat", pairedP: 0.6,
});

for (const trackRecord of ["backtest-only", "audited"]) {
  test(`overfit winner (${trackRecord}): DSR at N = 140 fails, spike at the vendor cell, grade <= C, Reject`, () => {
    const c = startedCase();
    const { g, grade } = graded(c, { trackRecord, res: overfit() });
    assert.equal(g.code, 0, g.text);
    assert.ok(atMostC(grade.grade), `grade ${grade.grade}`);
    assert.equal(grade.verdict, "Reject");
    assert.equal(grade.outcome, "reject");
    assert.ok(grade.rejectReasons.includes("dsrExcessAtHurdle"), "DSR at the hurdle named");
    assert.ok(grade.rejectReasons.includes("vendorCellLabel"), "no plateau named");
    assert.ok(!grade.rejectReasons.includes("psrExcess"), "PSR of the excess passes here; only selection fails");
    // only the DSR fails, so no naive/index line; selection luck at N instead.
    assert.equal(grade.naiveLine, false, "the PSR of the excess passes: not premium only");
    assert.equal(grade.selectionLuck, true, "not distinguishable from selection luck at N = 140");
  });
}

test("the hurdle N is vendor trials + grid cells: a plateau alone does not rescue a DSR fail at N = 140", () => {
  const c = startedCase();
  const { grade } = graded(c, { trackRecord: "audited", res: overfit({ plateau: "plateau", pattern: "stable" }) });
  assert.equal(grade?.verdict, "Reject");
  assert.deepEqual(grade.rejectReasons, ["dsrExcessAtHurdle"]);
});

test("DSR at the hurdle N missing from the P1 answer: the grade refuses, naming N", () => {
  const c = startedCase();
  const res = overfit();
  delete res.step1.excess.dsr[140];
  const { g } = graded(c, { res });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /140/);
});

test("noise: PSR of the excess below the hurdle, no edge vs naive, grade <= C, Reject", () => {
  const c = startedCase();
  const { g, grade } = graded(c, { res: noise() });
  assert.equal(g.code, 0, g.text);
  assert.ok(atMostC(grade.grade), `grade ${grade.grade}`);
  assert.equal(grade.verdict, "Reject");
  assert.equal(grade.outcome, "reject");
  assert.ok(grade.rejectReasons.includes("psrExcess"), "PSR below the hurdle named");
});
