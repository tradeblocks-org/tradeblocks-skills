// One sweep per plan axis, over the plan's whole neighbourhood.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { cli, startedCase, graded, writeJson, STRONG, PLAN, peak } from "./dd-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
import { hashOf } from "../skills/is-this-strategy-tradable/scripts/dd-lib.mjs";

const GRID = Array.from({ length: 39 }, (_, i) => 21 + i);
const rr = (...a) => cli("dd-run-request.mjs", ...a);
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
/** A frozen plan without reused optimizations and a run list in which this DD ran and used "own dte" over PLAN's dte. */
const ownOnly = (c) => {
  writeJson(join(c.root, "p.json"), { ...PLAN, reused: [] });
  assert.equal(rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")).code, 0);
  const runs = [{ name: "own dte", kind: "optimization", settingsFile: null, settingsSha256: null, ranges: { dte: [21, 59] }, why: null }];
  writeJson(join(c.dd, "run-list.json"), { approved: true, runsSha256: hashOf(runs), runs, earlier: [], used: ["own dte"] });
};

test("an own optimization without a verdict whose grid ends differ from the plan neighbourhood is refused by trials and grade", () => {
  const c = startedCase(); ownOnly(c);
  const r = atHurdle(STRONG(), 103); r.step2 = { plateau: [{ axis: "dte", optimization: "own dte", grid: [30, 35, 40], sharpe: { 30: 0.9, 35: 1, 40: 0.9 }, vendorCell: 35 }] };
  const { g } = graded(c, { res: r });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /step2.plateau dte: the grid runs 30 to 40, the plan neighbourhood dte is \[21, 59\]: save the optimization's cells over the plan's range/);
  const t = cli("dd-grade.mjs", "trials", "--dd-folder", c.dd);
  assert.equal(t.code, 1, t.text);
  assert.match(t.text, /the grid runs 30 to 40, the plan neighbourhood dte is \[21, 59\]/);
  // the full grid passes, without a verdict: N 139
  const c2 = startedCase(); ownOnly(c2);
  const s = atHurdle(STRONG(), 139); s.step2 = { plateau: [{ axis: "dte", optimization: "own dte", grid: GRID, sharpe: peak(GRID, 35), vendorCell: 35 }] };
  for (const k of ["raw", "excess", "excessCost2x"]) if (s.step1[k]) delete s.step1[k].trialSharpeVariance;
  const h = cli("dd-grade.mjs", "trials", "--dd-folder", (graded(c2, { res: s }), c2.dd));
  assert.match(h.text, /hurdle N 139 \(100 vendor trials \+ 39 grid cells\)/);
});

test("runs refuses a second sweep of an axis (one the plan reuses, or one listed before), naming it", () => {
  const c = startedCase(), base = join(c.run, "author_base.settings.json");
  assert.match(runList(c, [{ name: "own dte", kind: "optimization", settingsFile: base, axes: ["dte"] }]).text,
    /optimization "own dte" sweeps dte, which the plan's reused "dte sweep" sweeps already: one sweep per axis \(its cells count once in N\); drop "own dte"/);
  const d = startedCase(); writeJson(join(d.root, "p.json"), { ...PLAN, reused: [] });
  assert.equal(rr("plan", "--dd-folder", d.dd, "--from", join(d.root, "p.json")).code, 0);
  assert.match(runList(d, [{ name: "a", kind: "optimization", settingsFile: base, axes: ["dte"] }, { name: "b", kind: "optimization", settingsFile: base, axes: ["dte"] }]).text,
    /optimization "b" sweeps dte, which "a" of this run list sweeps already: one sweep per axis/);
  assert.equal(runList(d, [{ name: "a", kind: "optimization", settingsFile: base, axes: ["dte"] }, { name: "b", kind: "optimization", settingsFile: base, axes: ["profitTarget"] }]).code, 0);
  const rl = join(d.dd, "run-list.json"), l = JSON.parse(readFileSync(rl, "utf8")); writeJson(rl, { ...l, used: ["a"] }); // "a" ran and was used
  assert.match(runList(d, [{ name: "c", kind: "optimization", settingsFile: base, axes: ["dte"] }]).text, /optimization "c" sweeps dte, which "a" of an earlier run list sweeps already/);
});

test("the grade refuses a used own optimization on an axis the plan reuses (a run list not written by runs)", () => {
  const c = startedCase(), runs = [{ name: "own dte", kind: "optimization", settingsFile: null, settingsSha256: null, ranges: { dte: [21, 59] }, why: null }];
  writeJson(join(c.dd, "run-list.json"), { approved: true, runsSha256: hashOf(runs), runs, earlier: [], used: ["own dte"] });
  const r = atHurdle(STRONG(), 178); r.step2 = { plateau: [{ axis: "dte", optimization: "own dte", grid: GRID, sharpe: peak(GRID, 35), vendorCell: 35 }] };
  const { g } = graded(c, { res: r });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /own dte sweeps dte, which dte sweep sweeps already: one sweep per axis, its cells count once in N/);
});

test("an interim grade says interim on page 1 next to the grade", () => {
  const c = startedCase(), r = STRONG(); r.step1 = {}; r.step2 = { plateau: [] };
  const { grade, page1 } = graded(c, { res: r });
  assert.equal(grade.interim, true);
  assert.match(page1.split("\n")[0], /\(grade [ABC], interim \(step 1 not saved, not logged\), \w+\)/);
  const f = graded(startedCase(), { res: STRONG() });
  assert.doesNotMatch(f.page1, /interim/);
});
