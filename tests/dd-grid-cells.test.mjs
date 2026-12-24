// Cells of the step-2 sweeps, compact fill audit, units, one not-run item per plateau axis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, mkdirSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, STRONG, PLAN, skill } from "./dd-helpers.mjs";
import { AUDIT_ID } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";

const JUMP = { at: "exit", leg: "BACK", why: ["mid moved 387% against the minute before"] };
const flaggedTrade = (pl) => ({ dateOpened: "2022-11-04", timeOpened: "10:00:00", dateClosed: "2022-12-02", pl, artifacts: [JUMP] });
const head = (artifacts, counts = {}) => ({ ...AUDIT_ID, underlying: "SPX", quotePartitions: ["SPX"], quoteRange: { from: "2019-01-02", through: "2024-12-31" },
  tradesInRecord: 300, tradesInQuoteRange: 270, counts: { sampled: 84, quoted: 76, notQuoted: 8, outsideQuotes: 0, artifacts: artifacts.length, settledExits: 23, ...counts }, artifacts });

test("the fill audit is saved as its head, counts and the flagged trades only (no sample rows)", () => {
  const c = startedCase(), f = join(c.dd, "handover-check.json"), hc = readJson(f); writeJson(f, { ...hc, costNetPl: { ...hc.costNetPl, base: 100000 } });
  const r = STRONG(); r.step3 = { fillAudit: head([flaggedTrade(20000), { ...flaggedTrade(-5000), dateOpened: "2023-01-06" }]) };
  const { g, grade, page1 } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.metrics.fillArtifactPlShare, 0.25);
  assert.match(page1, /2022-11-04 to 2022-12-02 at exit, P\/L 20000 = 20.0% of the run's net P\/L/);
  assert.match(grade.notRun.find((n) => n.item === "fillAuditNotChecked").reason, /30 of 300 trades \(10.0%\)/);
  assert.ok(grade.reported.some((x) => /23 sampled exit\(s\) at expiry with a settled leg/.test(x)));
  const short = STRONG(); short.step3 = { fillAudit: head([flaggedTrade(20000)], { artifacts: 2 }) };
  assert.match(graded(startedCase(), { res: short }).g.text, /counts.artifacts 2 but 1 with artifacts/);
  const dd = readFileSync(join(skill, "references", "dd.md"), "utf8");
  assert.doesNotMatch(dd, /jq|per `sample` trade/);
});

test("no axis verdict -> the deciding metric names the not-run reason; one not-run item per plateau axis", () => {
  const r = STRONG(); r.step2 = { plateau: [] };
  r.notRun = [{ step: 2, item: "plateau dte (is-this-optimum-real)", reason: "the agent's reason" }];
  const c = startedCase(), { g, grade } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  const report = readFileSync(join(c.dd, "report.md"), "utf8");
  assert.doesNotMatch(report, /undefined/);
  assert.match(report, /- vendorCellLabel: not run \(no plateau verdict on any plan axis/);
  const dte = grade.notRun.filter((n) => n.step === 2 && /^plateau dte/.test(n.item));
  assert.equal(dte.length, 1, JSON.stringify(dte));
  assert.match(dte[0].reason, /no plateau verdict for the plan neighbourhood axis dte.*; the agent's reason/);
});

test("alpha's alphaAnnualized (a fraction) shows in percent with the unit", () => {
  const r = STRONG();
  r.step4 = { alpha: { observations: 1200, alphaAnnualized: 0.0101, alphaUsdPerDay: 4, alphaT: 0.41, alphaP: 0.68, beta: 0.135, rSquared: 0.1, window: { from: "2019-01-03", through: "2024-12-31" } } };
  const c = startedCase(), { g } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.match(readFileSync(join(c.dd, "report.md"), "utf8"), /alphaAnnualized: 1.01 %/);
});

// The hurdle N's cells and the trial variance come from the per-cell
// Sharpe of every step-2 optimization, a reused one's from its source DD with or without a record; plan checks the range.
const DTE = { 30: 0.42, 35: 0.4, 40: 0.43, 45: 0.46, 50: 0.5, 55: 0.49, 60: 0.53, 65: 0.57, 70: 0.69, 75: 0.64, 80: 0.53, 85: -2.05 };
const TP = { 10: 0.27, 15: 0.42, 20: 0.59, 25: 0.59, 30: 0.53, 35: 0.61, 40: 0.65, 45: 0.7, 50: 0.68, 55: 0.6, 60: 0.55, 65: 0.59, 70: 0.58, 75: 0.55, 80: 0.54 };
/** An earlier DD in the form without a record: verdicts name the Option Omega id, per-cell Sharpe and vendor cell, no record. */
const oldSource = (c) => {
  const src = join(c.root, "old-form-dd"); mkdirSync(src);
  writeJson(join(src, "run-list.json"), { approved: true, runs: [{ name: "dte sweep", kind: "optimization" }, { name: "tp sweep", kind: "optimization" }], used: ["dte sweep", "tp sweep"] });
  writeJson(join(src, "dd-results.json"), { step2: { gridCells: 27, plateau: [{ axis: "dte", optimization: "OOID-DTE", vendorCell: 60, sharpe: DTE }, { axis: "profitTarget", optimization: "OOID-TP", vendorCell: 30, sharpe: TP }] } });
  return src;
};
const NB = { dte: [30, 85], profitTarget: [10, 80] };
const planOn = (c, src, nb = NB, axis = true) => { writeJson(join(c.root, "p.json"), { ...PLAN, plateau: { neighbourhood: nb, tolerance: 0.25 },
  reused: [{ name: "dte sweep", kind: "optimization", sourceDd: src, ...(axis ? { axis: "dte" } : {}) }, { name: "tp sweep", kind: "optimization", sourceDd: src, ...(axis ? { axis: "profitTarget" } : {}) }] });
  return cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")); };
const reusedOnly = (typed = {}) => { const r = atHurdle(STRONG(), 126); r.step2 = { plateau: [{ axis: "dte", optimization: "dte sweep" }, { axis: "profitTarget", optimization: "tp sweep" }], ...typed }; return r; };

test("a source without a record still gives its cells: 26 unique cells (two sweeps through one vendor cell) and their daily-Sharpe variance; a plain sum is refused", () => {
  const c = startedCase(), p = planOn(c, oldSource(c));
  assert.equal(p.code, 0, p.text);
  const { g, grade } = graded(c, { res: reusedOnly() });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 126);
  assert.equal(grade.step2Cells.gridCells, 26);
  assert.ok(Math.abs(grade.step2Cells.trialSharpeVariance - 0.0010664) < 5e-8, String(grade.step2Cells.trialSharpeVariance));
  assert.match(g.text, /hurdle N 126 \(100 vendor trials \+ 26 grid cells\), trialSharpeVariance 0.00106641/);
  assert.equal(grade.notRun.filter((n) => /^plateau /.test(n.item)).length, 2, "no record: both plateaus not run, their cells counted");
  const c2 = startedCase(); planOn(c2, oldSource(c2));
  assert.match(graded(c2, { res: reusedOnly({ gridCells: 27 }) }).g.text, /step2.gridCells 27 is not the 26 unique cells of the step-2 optimizations \(the vendor cell once\): leave gridCells out/);
  const c3 = startedCase(); planOn(c3, oldSource(c3));
  assert.match(graded(c3, { res: reusedOnly({ trialSharpeVariance: 0.0004 }) }).g.text, /step2.trialSharpeVariance 0.0004 is not 0.00106641\d*, the variance of the daily Sharpe over those 26 cells/);
});

test("plan refuses a reused grid that does not span the plan neighbourhood, naming the source's range; an id-named source needs the axis", () => {
  const c = startedCase(), src = oldSource(c);
  assert.match(planOn(c, src, { ...NB, profitTarget: [15, 80] }).text, /reused "tp sweep": its grid in .*old-form-dd\/dd-results.json runs 10 to 80, the plan neighbourhood profitTarget is \[15, 80\]: set the neighbourhood to \[10, 80\]/);
  assert.match(planOn(c, src, NB, false).text, /reused "dte sweep": .*old-form-dd\/dd-results.json: the source's step2.plateau names no optimization "dte sweep" .*: add its axis to the reused entry, or list a new optimization in runs/);
  assert.match(planOn(c, src, { dte: [30, 85] }).text, /reused "tp sweep" sweeps profitTarget, which is not in the plan neighbourhood/);
  assert.equal(planOn(c, src).code, 0);
});

// V1 = one axis per optimization; a two-axis optimization is refused naming the next step.
test("runs refuses a two-axis optimization naming one optimization per axis; the grade's refusal names it too", () => {
  const c = startedCase(), base = join(c.run, "author_base.settings.json"), runs = (r) => {
    writeJson(join(c.root, "runs.json"), r); return cli("dd-run-request.mjs", "runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
  assert.match(runs([{ name: "both", kind: "optimization", settingsFile: base, axes: ["dte", "profitTarget"] }]).text,
    /optimization "both" sweeps 2 axes \(dte, profitTarget\): one axis per optimization; list one optimization per axis \(e\.g\. "both dte" with axes \["dte"\], "both profitTarget" with axes \["profitTarget"\]\)/);
  assert.match(runs([{ name: "both", kind: "optimization", settingsFile: base, ranges: { dte: [21, 60], profitTarget: [25, 75] } }]).text, /sweeps 2 axes .*one axis per optimization/);
  const r = atHurdle(STRONG(), 126); r.step2 = { plateau: [{ axis: "dte", optimization: "both" }, { axis: "profitTarget", optimization: "both" }] };
  assert.match(graded(startedCase(), { res: r }).g.text, /step2.plateau profitTarget: both is named for two axes: one axis per optimization; run one optimization per axis and save one verdict each/);
});
