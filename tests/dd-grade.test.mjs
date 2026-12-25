// Fields left null as in templates/dd-results.json are "not run", never a number (null < 0.05 is true in JS).
// The paired test (C4), the stress count (C6) and the cost-grid net P/L come from the triage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { cli, caseFolders, startedCase, unclear, graded, readJson, writeJson, STRONG, stable, record } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";

const strong = () => { const res = STRONG(); res.step1.excessCost2x = { ...res.step1.excess, blockId: "syn-cost_2x", strategy: "SYN author slip2x" }; return res; };

test("null OOS: not run, no grade A", () => {
  const res = strong();
  res.step1.oosObservations = null;
  const { g, grade } = graded(startedCase(), { trackRecord: "audited", res });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.gradeA.oosAtLeastMinTrl, false);
  assert.equal(grade.grade, "B");
});

test("the triage's C4 capped (interval or coverage): no grade A", () => {
  const c = startedCase(unclear([{ id: "C4", reason: "C4 coverage not recorded" }]), "yes, run the DD despite C4");
  const { g, grade } = graded(c, { trackRecord: "audited", res: strong() });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.gradeA.pairedC4, false);
  assert.equal(grade.grade, "B");
});

test("the triage's C6 not run: stress count unknown, listed not run, cap B", () => {
  const c = startedCase((h) => { h.checks.C6 = { metrics: null, threshold: [], outcome: "not run", counted: false }; });
  const { g, grade } = graded(c, { trackRecord: "audited", res: strong() });
  assert.equal(g.code, 0, g.text);
  assert.ok(grade.notRun.some((n) => n.item === "stressPeriodsInRecord"));
  assert.ok(grade.caps.some((x) => x.id === "noStressPeriod"));
  assert.equal(grade.grade, "B");
});

test("the triage's C6 with no stress period in the record: cap B", () => {
  const c = startedCase((h) => { h.checks.C6.metrics.stressPeriodsInRecord = 0; });
  const { grade } = graded(c, { trackRecord: "audited", res: strong() });
  assert.equal(grade?.grade, "B");
});

const AUDIT = toolAudit([toolTrade("worstDay"), toolTrade("bestDay")]);
// every plan neighbourhood axis (dte, profitTarget) needs its plateau verdict for grade A.
const audited = () => { const res = strong(); res.step2.plateau.push(stable("profitTarget", [25, 50, 75], 50)); res.step3 = { fillAudit: AUDIT }; return atHurdle(res); };

test("all grade A conditions met on an audited record: grade A, Tradable", () => {
  const { grade } = graded(startedCase(), { trackRecord: "audited", res: audited() });
  assert.equal(grade.grade, "A");
  assert.equal(grade.verdict, "Tradable");
});

test("no plateau verdict or no fill audit -> no grade A, each listed not run", () => {
  const noPlateau = audited(); noPlateau.step2.plateau = [];
  const a = graded(startedCase(), { trackRecord: "audited", res: noPlateau }).grade;
  assert.equal(a.grade, "B");
  assert.equal(a.gradeA.plateauVerdictPresent, false);
  assert.ok(a.notRun.some((n) => n.item === "vendorCellLabel"));
  const b = graded(startedCase(), { trackRecord: "audited", res: strong() }).grade;
  assert.equal(b.grade, "B");
  assert.equal(b.gradeA.fillAudit, false);
  const unquoted = audited(); unquoted.step3.fillAudit = toolAudit(AUDIT.sample.map((t) => ({ ...t, legsQuoted: false })));
  assert.equal(graded(startedCase(), { trackRecord: "audited", res: unquoted }).grade.grade, "B", "an audit that checked nothing is not run");
});

test("a plateau pattern outside the label map is refused, never counted as a plateau", () => {
  const res = strong();
  res.step2.plateau = [{ axis: "dte", ...record("dte", "stable-ish") }];
  const { g } = graded(startedCase(), { trackRecord: "audited", res });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /stable-ish/);
  assert.match(g.text, /stable, cliff/);
});

test("cost grid net P/L comes from the triage's check-results.json; a missing one is listed not run", () => {
  const c = caseFolders();
  const cr = readJson(join(c.run, "check-results.json"));
  writeJson(join(c.run, "check-results.json"), { ...cr, netPl: { author: 12000, author_base: 9000, naive: 4000, cost_2x: 7000 } });
  assert.equal(cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log).code, 0);
  const hc = readJson(join(c.dd, "handover-check.json"));
  assert.deepEqual(hc.costNetPl, { 0: 12000, base: 9000, "2x": 7000 });
  assert.equal(hc.triage.C7.metrics.cost2xPl, 8000);
  // The fixture's check-results.json has no netPl: the grade lists each level not run.
  const { grade } = graded(startedCase(), { trackRecord: "audited", res: strong() });
  assert.deepEqual(grade.notRun.filter((n) => n.step === 3 && n.item.startsWith("cost")).map((n) => n.item), ["cost 0", "cost base", "cost 2x"]);
});
