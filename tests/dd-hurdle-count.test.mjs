// The hurdle N counts every sweep the DD rests on, with or without a verdict; interim grades.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, STRONG, PLAN, peak, skill } from "./dd-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
import { hashOf } from "../skills/is-this-strategy-tradable/scripts/dd-lib.mjs";

const GRID = Array.from({ length: 39 }, (_, i) => 21 + i);
/** var_samp of the daily Sharpe (annual / sqrt 252) over the given annual Sharpe values. */
const varSamp = (xs) => { const d = xs.map((x) => x / Math.sqrt(252)), m = d.reduce((a, x) => a + x, 0) / d.length; return d.reduce((a, x) => a + (x - m) ** 2, 0) / (d.length - 1); };
/** startedCase reuses "dte sweep" (GRID, peak at 35) and "tp sweep" (cells 25 = vendor cell, 75 at 0.9): 39 + 1 unique cells. */
const BOTH = varSamp([...GRID.map((x) => peak(GRID, 35)[x]), 0.9]);
const withVariance = (r, v) => { for (const k of ["raw", "excess", "excessCost2x"]) if (r.step1[k]) r.step1[k] = { ...r.step1[k], trialSharpeVariance: v }; return r; };

test("N counts every reused optimization of the plan, verdict or not (step2.plateau = [] keeps both sweeps' cells)", () => {
  const r = withVariance(atHurdle(STRONG(), 140), BOTH); r.step2 = { plateau: [] };
  const c = startedCase(), { g, grade } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 140);
  assert.match(g.text, /hurdle N 140 \(100 vendor trials \+ 40 grid cells\)/);
  const d = withVariance(atHurdle(STRONG(), 140), BOTH); // the dte verdict saved, tp's left out: the same N
  assert.equal(graded(startedCase(), { res: d }).grade?.hurdleTrials, 140);
});

// A source in the form without a record: two sweeps named by their Option Omega id, no record.
const DTE = { 30: 0.42, 35: 0.4, 40: 0.43, 45: 0.46, 50: 0.5, 55: 0.49, 60: 0.53, 65: 0.57, 70: 0.69, 75: 0.64, 80: 0.53, 85: -2.05 };
const TP = { 10: 0.27, 15: 0.42, 20: 0.59, 25: 0.59, 30: 0.53, 35: 0.61, 40: 0.65, 45: 0.7, 50: 0.68, 55: 0.6, 60: 0.55, 65: 0.59, 70: 0.58, 75: 0.55, 80: 0.54 };
const oldPlan = (c, tp = TP) => {
  const src = join(c.root, "old-form-dd"); mkdirSync(src);
  writeJson(join(src, "run-list.json"), { approved: true, runs: [{ name: "dte sweep", kind: "optimization" }, { name: "tp sweep", kind: "optimization" }], used: ["dte sweep", "tp sweep"] });
  writeJson(join(src, "dd-results.json"), { step2: { plateau: [{ axis: "dte", optimization: "OOID-DTE", vendorCell: 60, sharpe: DTE }, { axis: "profitTarget", optimization: "OOID-TP", vendorCell: 30, sharpe: tp }] } });
  writeJson(join(c.root, "p.json"), { ...PLAN, plateau: { neighbourhood: { dte: [30, 85], profitTarget: [10, 80] }, tolerance: 0.25 },
    reused: [{ name: "dte sweep", kind: "optimization", sourceDd: src, axis: "dte" }, { name: "tp sweep", kind: "optimization", sourceDd: src, axis: "profitTarget" }] });
  return cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json"));
};

test("the 26-cell source with the profitTarget verdict left out keeps N 126", () => {
  const c = startedCase(); assert.equal(oldPlan(c).code, 0);
  const r = atHurdle(STRONG(), 126); r.step2 = { plateau: [{ axis: "dte", optimization: "dte sweep" }] };
  const { g, grade } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 126);
  assert.ok(Math.abs(grade.step2Cells.trialSharpeVariance - 0.0010664) < 5e-8, String(grade.step2Cells.trialSharpeVariance));
});

/** A run list in which this DD ran and used its own optimization "own dte" over PLAN's dte. */
const ownUsed = (c) => { const runs = [{ name: "own dte", kind: "optimization", settingsFile: null, settingsSha256: null, ranges: { dte: [21, 59] }, why: null }];
  writeJson(join(c.dd, "run-list.json"), { approved: true, runsSha256: hashOf(runs), runs, earlier: [], used: ["own dte"] }); };

test("a used own optimization counts; without saved cells it is refused naming the next step, its cells without a verdict cost a label only", () => {
  const plain = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); ownUsed(c); return c; };
  const c = plain(startedCase()); // R12e: a plan without reused sweeps (one sweep per axis)
  const r = atHurdle(STRONG(), 139); r.step2 = { plateau: [] };
  assert.match(graded(c, { res: r }).g.text, /own dte is a used optimization of run-list.json without saved cells: save its axis, grid .*vendorCell in step2.plateau, with or without the optimum check's record: it enters the hurdle N/);
  const own = { axis: "dte", optimization: "own dte", grid: GRID, sharpe: peak(GRID, 35), vendorCell: 35 }; // its cells, no optimum check
  const s = atHurdle(STRONG(), 139); s.step2 = { plateau: [own] };
  const { g, grade } = graded(plain(startedCase()), { res: s });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 139, "100 + 39 own");
  assert.match(grade.notRun.find((n) => n.item === "plateau dte").reason, /no optimum-check record for own dte/);
  // an own sweep of an axis the plan reuses is refused
  const c3 = startedCase(); ownUsed(c3);
  const t = atHurdle(STRONG(), 178); t.step2 = { plateau: [own] };
  assert.match(graded(c3, { res: t }).g.text, /own dte sweeps dte, which dte sweep sweeps already: one sweep per axis/);
});

test("trials prints N and the trial variance and writes no grade.json; log refuses an interim grade", () => {
  const c = startedCase(), r = STRONG(); r.step1 = {}; r.step2 = { plateau: [] };
  graded(c, { res: r }); // opens dd-results.json; this grade has step 1 empty
  const f = join(c.dd, "grade.json");
  assert.ok(existsSync(f));
  assert.equal(readJson(f).interim, true);
  const before = readFileSync(c.log, "utf8");
  assert.match(cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--test").text, /grade.json is interim: step 1 is not saved/);
  assert.match(cli("dd-grade.mjs", "log", "--dd-folder", c.dd).text, /grade.json is interim/);
  assert.equal(readFileSync(c.log, "utf8"), before);
  const d = startedCase(); graded(d, { res: r });
  const g = join(d.dd, "grade.json"); rmSync(g); // the agent asks trials only: no grade before step 1
  const t = cli("dd-grade.mjs", "trials", "--dd-folder", d.dd);
  assert.equal(t.code, 0, t.text);
  assert.match(t.text, /hurdle N 140 \(100 vendor trials \+ 40 grid cells\), trialSharpeVariance 0\.000\d+/);
  assert.ok(!existsSync(g), "trials writes no grade.json");
  assert.match(cli("dd-grade.mjs", "log", "--dd-folder", d.dd, "--test").text, /grade.json not found/);
  const dd = readFileSync(join(skill, "references", "dd.md"), "utf8");
  assert.match(dd, /dd-grade.mjs trials --dd-folder/);
});

test("step 1 listed not run by the agent (no get_sharpe_inference) is a final grade, not interim", () => {
  const c = startedCase(), r = STRONG(); r.step1 = {}; r.step2 = { plateau: [] };
  r.notRun = [{ step: 1, item: "psrExcess", reason: "TradeBlocks has no get_sharpe_inference" }, { step: 1, item: "dsrExcessAtHurdle", reason: "TradeBlocks has no get_sharpe_inference" }];
  const { g, grade } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.ok(!grade.interim);
  assert.equal(cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--test").code, 0);
});

test("a cell without a Sharpe counts in N, stays out of the variance and is named; plan names it instead of refusing", () => {
  const c = startedCase(), tp = { ...TP, 80: null };
  const p = oldPlan(c, tp);
  assert.equal(p.code, 0, p.text);
  assert.match(p.text, /tp sweep: cell 80 without a Sharpe \(counted in N, left out of the trial variance\)/);
  const r = atHurdle(STRONG(), 126); r.step2 = { plateau: [{ axis: "dte", optimization: "dte sweep" }] };
  const xs = [...Object.values(DTE), ...Object.entries(TP).filter(([k]) => k !== "30" && k !== "80").map(([, v]) => v)];
  withVariance(r, varSamp(xs));
  const { g, grade } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 126);
  assert.ok(Math.abs(grade.step2Cells.trialSharpeVariance - varSamp(xs)) < 1e-12);
  assert.deepEqual(grade.step2Cells.withoutSharpe, [{ optimization: "tp sweep", axis: "profitTarget", cells: [80] }]);
  assert.ok(grade.reported.some((x) => /tp sweep \(profitTarget\): cell 80 without a Sharpe: counted in N, left out of the trial variance/.test(x)), JSON.stringify(grade.reported));
  // fewer than 2 cells with a Sharpe: the variance is null and P1 uses its default
  const d = startedCase();
  writeJson(join(d.root, "p.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", d.dd, "--from", join(d.root, "p.json")).code, 0);
  ownUsed(d);
  const s = atHurdle(STRONG(), 139); s.step2 = { plateau: [{ axis: "dte", optimization: "own dte", grid: GRID, sharpe: { 35: 1 }, vendorCell: 35 }] };
  const h = graded(d, { res: s });
  assert.equal(h.g.code, 0, h.g.text);
  assert.equal(h.grade.step2Cells.trialSharpeVariance, null);
  assert.match(h.g.text, /trialSharpeVariance null \(P1 uses 1\/T\)/);
});
