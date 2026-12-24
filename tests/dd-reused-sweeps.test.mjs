// Optimizations reused from an earlier DD, the DSR line, the tool's own fill-audit answer, ranges from the plan, log --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, STRONG, PLAN, thresholds, record, p1, tbP1, skill } from "./dd-helpers.mjs";
import { AUDIT_ID } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
/** R12e: a frozen plan without reused sweeps, so an own optimization may sweep a plan axis. */
const noReuse = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); return c; };

const rr = (...a) => cli("dd-run-request.mjs", ...a);
const plan = (c, draft) => { writeJson(join(c.root, "p.json"), draft); return rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")); };
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
const withAxis = (p) => { const r = STRONG(); r.step2.plateau[0] = p; return r; };

test("a tolerance-dependent spike gets the sensitivity line; without the cells it says not computed", () => {
  const grid = [21, 28, 35, 42, 59], sharpe = { 21: 0.5, 28: 0.7, 35: 1, 42: 0.7, 59: 0.5 };
  const { g, grade, page1 } = graded(startedCase(), { res: atHurdle(withAxis({ axis: "dte", grid, sharpe, vendorCell: 35, ...record("dte", "fewCells") }), 106) }); // + the reused tp sweep's high end
  assert.equal(g.code, 0, g.text);
  assert.ok(grade.rejectReasons.includes("vendorCellLabel"));
  assert.match(page1, /dte: spike at the plan tolerance 0.25 \(pattern fewCells; region 35 to 35\); plateau at 0.5 \(region 21 to 59\): the verdict flips at 0.5/);
  // a reused sweep's cells are always the source's (plan refuses a source without them), so its line is computed
  const bare = graded(startedCase(), { res: withAxis({ axis: "dte", ...record("dte", "cliff") }) });
  assert.equal(bare.g.code, 0, bare.g.text);
  assert.match(bare.page1, /dte: spike at the plan tolerance 0.25 \(pattern cliff; region 30 to 40\)/);
});

test("no plateau verdict on any axis: the vendorCellLabel item says why, not \"no TradeBlocks answer\"", () => {
  const r = STRONG(); r.step2.plateau = [];
  assert.match(graded(startedCase(), { res: r }).grade.notRun.find((n) => n.item === "vendorCellLabel").reason, /no plateau verdict on any plan axis/);
});

test("a plan filter without a step-2 verdict is listed not run on page 1", () => {
  const c = startedCase();
  assert.equal(plan(c, { ...PLAN, filters: ["vix < 30"], reused: c.reused }).code, 0);
  const { grade, page1 } = graded(c, { res: STRONG() });
  assert.match(grade.notRun.find((n) => n.item === "filter vix < 30").reason, /no is-this-filter-real verdict/);
  assert.match(page1, /step 2 filter vix < 30/);
  const c2 = startedCase();
  plan(c2, { ...PLAN, filters: ["vix < 30"], reused: c2.reused });
  const r = STRONG(); r.step2.filters = [{ filter: "vix < 30", outcome: "not real" }];
  assert.ok(!graded(c2, { res: r }).grade.notRun.some((n) => /^filter/.test(n.item)));
});

test("a run the source used under an earlier run list is found; a refusal names the used optimizations", () => {
  const c = startedCase(), src = join(c.root, "earlier-dd-3"); mkdirSync(src);
  writeJson(join(src, "run-list.json"), { approved: true, runs: [{ name: "exit 1 DTE", kind: "backtest" }], earlier: [{ name: "dte sweep", kind: "optimization" }], used: ["dte sweep"] });
  writeJson(join(src, "dd-results.json"), { step2: { plateau: [{ axis: "dte", optimization: "OPT77", sharpe: { 21: 1, 59: 0.9 }, vendorCell: 21 }] } });
  const ok = plan(c, { ...PLAN, reused: [{ name: "dte sweep", kind: "optimization", sourceDd: src, axis: "dte", id: "OPT77" }] });
  assert.equal(ok.code, 0, ok.text);
  assert.match(plan(c, { ...PLAN, reused: [{ name: "tp sweep", kind: "optimization", sourceDd: src, id: "OPT77" }] }).text, /used optimizations there: dte sweep/);
});

test("requires lists the get_greeks_attribution options dd.md names", () => {
  assert.deepEqual(thresholds.requires.tools.get_greeks_attribution, ["mode"]);
  assert.match(readFileSync(join(skill, "references", "dd.md"), "utf8"), /`block_id`/);
});

test("page 1 shows the DSR of the excess at each trial count asked and the break-even N", () => {
  const dsr = { 1: 0.96125, 10: 0.31475, 100: 0.02235, 140: 0.01625, 1000: 0.00083 };
  const r = STRONG(); // N = 100 + the 40 cells the grade counts
  r.step1.raw = tbP1(p1({ psr: 0.998, dsr: { ...dsr, 140: 0.5 } }));
  r.step1.excess = tbP1(p1({ psr: 0.96125, dsr, breakEvenTrials: 1 }), "author_base", "naive");
  const { g, page1 } = graded(startedCase(), { res: r });
  assert.equal(g.code, 0, g.text);
  assert.match(page1, /DSR of the excess over naive by trials:\*\* 0.961 at 1 · 0.315 at 10 · 0.0223 at 100 · 0.0163 at 140 \(N\) · 0.000830 at 1000; break-even N 1: from 2 trials on the DSR is 0.95 or less/);
});

test("the grade lists no step item twice (an agent item and its own partial item)", () => {
  const r = STRONG();
  r.step4 = { greeks: { tradesDecomposed: 57, tradesTotal: 338, totalPnl: 1, executionEdge: 0, attribution: [], precision: null } };
  r.notRun = [{ step: 4, item: "greeks partial", reason: "agent's own" }];
  const { grade } = graded(startedCase(), { res: r });
  assert.equal(grade.notRun.filter((n) => n.item === "greeks partial").length, 1);
  assert.match(readFileSync(join(skill, "references", "dd.md"), "utf8"), /`alpha partial`[^|]*add none of your own/);
});

test("drawdown values on one scale with the unit: a missing summary field is no refusal", () => {
  const r = STRONG();
  r.step4 = { monteCarlo: { randomSeed: 42, numSimulations: 1000, probabilityOfProfit: 1, medianAnnualizedReturn: 0.0472, medianMaxDrawdown: 0.0565, p5TotalReturn: 0.152, resampleMethod: "marked-daily", initialCapital: 100000 },
    drawdown: { peakDate: "2025-04-14", troughDate: "2025-07-31", maxDrawdown: 27100, maxDrawdownPct: 4.2256 } };
  const c = startedCase(), { g } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  const report = readFileSync(join(c.dd, "report.md"), "utf8");
  assert.match(report, /medianMaxDrawdown: 5.65 %/);
  assert.match(report, /maxDrawdownPct: 4.23 %/);
});

const AUDIT = (sample, counts = {}) => ({ ...AUDIT_ID, underlying: "SPX", quotePartitions: ["SPX"], artifactThresholds: { widthOverMid: 0.5, midJump: 0.2 },
  quoteRange: { from: "2019-01-02", through: "2024-12-31" }, tradesInRecord: 300, tradesInQuoteRange: 300,
  counts: { sampled: sample.length, quoted: sample.filter((t) => t.legsQuoted).length, notQuoted: sample.filter((t) => !t.legsQuoted).length, artifacts: sample.filter((t) => t.artifacts?.length).length, ...counts }, sample });
const JUMP = { at: "exit", leg: "BACK", why: ["mid moved 737.1% against the minute before"] };
const trade = (drawnAs, pl, artifacts = []) => ({ dateOpened: "2022-11-04", timeOpened: "10:00:00", dateClosed: "2022-12-02", drawnAs: [drawnAs], legsQuoted: true, pl, artifacts });

test("the grade reads audit_fills' own per-trade artifacts and counts", () => {
  const c = startedCase(), f = join(c.dd, "handover-check.json"), hc = readJson(f); writeJson(f, { ...hc, costNetPl: { ...hc.costNetPl, base: 100000 } });
  const r = STRONG(); r.step3 = { fillAudit: AUDIT([trade("worstDay", -500), trade("bestDay", 40000, [JUMP])]) };
  const { g, grade, page1 } = graded(c, { res: r });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.metrics.fillArtifactPlShare, 0.4);
  assert.match(page1, /2022-11-04 to 2022-12-02 at exit, P\/L 40000 = 40.0% of the run's net P\/L 100000.00: BACK mid moved 737.1% against the minute before/);
  const dropped = STRONG(); dropped.step3 = { fillAudit: AUDIT([trade("worstDay", -500), trade("bestDay", 40000)], { artifacts: 1 }) };
  assert.match(graded(startedCase(), { res: dropped }).g.text, /counts.artifacts 1 but 2 sampled trades, 0 with artifacts/);
  const other = STRONG(); other.step3 = { fillAudit: { ...AUDIT([trade("worstDay", 1)]), artifactThresholds: { widthOverMid: 1, midJump: 0.2 } } };
  assert.match(graded(startedCase(), { res: other }).g.text, /artifactThresholds/);
});

test("plan takes vendorTrials from the intake (a typed value is not read)", () => {
  const c = startedCase();
  assert.equal(plan(c, { ...PLAN, vendorTrials: 1, reused: c.reused }).code, 0);
  assert.equal(readJson(join(c.dd, "dd-plan.json")).vendorTrials, 100);
  assert.ok(!("vendorTrials" in readJson(join(skill, "templates", "dd-plan.json"))));
});

test("runs writes an optimization's ranges from the frozen plan for the axes it names", () => {
  const c = noReuse(startedCase()), base = join(c.run, "author_base.settings.json");
  assert.equal(runList(c, [{ name: "dte", kind: "optimization", settingsFile: base, axes: ["dte"] }]).code, 0);
  assert.deepEqual(readJson(join(c.dd, "run-list.json")).runs[0].ranges, { dte: [21, 59] });
  assert.match(runList(c, [{ name: "stop", kind: "optimization", settingsFile: base, axes: ["stop"] }]).text, /axes \["stop"\] must name plan axes \(dte, profitTarget\)/);
});

test("log --test copies the triage's log into the DD folder and writes there only", () => {
  const c = startedCase();
  assert.equal(graded(c, { res: STRONG() }).g.code, 0);
  const before = readFileSync(c.log, "utf8"), r = cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--test");
  assert.equal(r.code, 0, r.text);
  assert.equal(readFileSync(c.log, "utf8"), before, "the real log is unchanged");
  const copy = join(c.dd, "verdict-log.test.jsonl");
  assert.ok(existsSync(copy));
  assert.equal(JSON.parse(readFileSync(copy, "utf8").trim().split("\n").at(-1)).test, true);
});

// a reused optimization's record, grid and per-cell Sharpe are the source DD's, never typed;
// a source without a record in the current form -> that axis's plateau is listed not run.
const GRID = [30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85];
const SHARPE = Object.fromEntries(GRID.map((x, i) => [x, [0.42, 0.4, 0.43, 0.46, 0.5, 0.49, 0.53, 0.57, 0.69, 0.64, 0.53, -2.05][i]]));
const CHECK = { skill: "is-this-optimum-real", version: "4.0.2", inputs: { optimizationId: "OPT123abc", metric: "sharpeRatio", tolerance: 0.25 }, pattern: "stable" };
/** An earlier DD that ran "old dte sweep"; `entry` = its saved plateau verdict (the form without a record had only the id). */
const source = (c, entry, dir = "src-dd") => {
  const src = join(c.root, dir); mkdirSync(src);
  writeJson(join(src, "run-list.json"), { approved: true, runs: [{ name: "old dte sweep", kind: "optimization" }, { name: "dte best", kind: "scratch" }], used: ["old dte sweep", "dte best"] });
  writeJson(join(src, "dd-results.json"), { step2: { plateau: [{ axis: "dte", ...entry }] } });
  return src;
};
const reuse = (c, src, over = {}) => plan(c, { ...PLAN, plateau: { ...PLAN.plateau, neighbourhood: { dte: [30, 85] } }, reused: [{ name: "old dte sweep", kind: "optimization", sourceDd: src, axis: "dte" }], ...over });
const gradeOn = (c, p) => { const r = STRONG(); r.step2 = { gridCells: 12, plateau: [{ axis: "dte", optimization: "old dte sweep", ...p }] };
  for (const k of ["raw", "excess"]) r.step1[k].dsr[112] = r.step1[k].dsr[140]; return graded(c, { res: r }); };

test("a source DD without an optimum-check record (only the id) -> the axis's plateau is listed not run", () => {
  const c = startedCase(), src = source(c, { optimization: "Y86GGPIgWvYzodmCP33u", sharpe: SHARPE, vendorCell: 60 });
  const p = reuse(c, src);
  assert.equal(p.code, 0, p.text);
  assert.match(p.text, /reused old dte sweep: no optimum-check record in the source DD, its plateau will be listed not run/);
  assert.deepEqual(readJson(join(c.dd, "dd-plan.json")).reused, [{ name: "old dte sweep", kind: "optimization", sourceDd: src, axis: "dte", id: null, record: false }]);
  const { g, grade, page1 } = gradeOn(c, {});
  assert.equal(g.code, 0, g.text);
  assert.match(grade.notRun.find((n) => n.item === "plateau dte").reason, /source DD .*src-dd has no optimum-check record for old dte sweep/);
  assert.ok(!grade.rejectReasons.includes("vendorCellLabel") && grade.gradeA.plateauVerdictPresent === false);
  assert.match(page1, /step 2 plateau dte: source DD/);
  assert.match(readFileSync(join(c.dd, "report.md"), "utf8"), /old dte sweep, optimization \(no optimum-check record\) from/);
  const c2 = startedCase(); reuse(c2, source(c2, { optimization: "Y86GGPIgWvYzodmCP33u", sharpe: SHARPE, vendorCell: 60 }));
  assert.match(gradeOn(c2, { optimumCheck: CHECK }).g.text, /optimumCheck of the reused old dte sweep is typed, but .*dd-results.json has no optimum-check record for it: leave optimumCheck out/);
});

test("a source DD with a record -> plan reads the id, the grade copies record, grid and Sharpe; a typed one that differs is refused", () => {
  const c = startedCase(), src = source(c, { optimization: "old dte sweep", grid: GRID, sharpe: SHARPE, vendorCell: 60, optimumCheck: CHECK });
  assert.equal(reuse(c, src).code, 0);
  assert.deepEqual(readJson(join(c.dd, "dd-plan.json")).reused[0], { name: "old dte sweep", kind: "optimization", sourceDd: src, axis: "dte", id: "OPT123abc", record: true });
  const { g, grade, page1 } = gradeOn(c, {});
  assert.equal(g.code, 0, g.text);
  assert.deepEqual(grade.plateauSensitivity[0].at.map((x) => [x.tolerance, x.label]), [[0.25, "slope"], [0.5, "plateau"]]);
  // the source recorded stable; the grade's rule gives slope: one line says so
  assert.match(page1, /the optimum check of the source DD .*src-dd recorded stable \(plateau\); the grade's region rule gives slope/);
  assert.match(readFileSync(join(c.dd, "report.md"), "utf8"), /reused from earlier DDs: 1 \(old dte sweep, optimization OPT123abc from .*src-dd\)/);
  const c2 = startedCase(); reuse(c2, source(c2, { optimization: "old dte sweep", grid: GRID, sharpe: SHARPE, vendorCell: 60, optimumCheck: CHECK }));
  assert.match(gradeOn(c2, { sharpe: { ...SHARPE, 60: 0.9 } }).g.text, /sharpe of the reused old dte sweep differs from the source record in .*src-dd\/dd-results.json: leave sharpe out/);
});

test("plan needs no id; a record at another tolerance or a scratch run is refused naming the next step", () => {
  const c = startedCase(), src = source(c, { optimization: "old dte sweep", grid: GRID, sharpe: SHARPE, vendorCell: 60, optimumCheck: { ...CHECK, inputs: { ...CHECK.inputs, tolerance: 0.5 } } });
  assert.match(reuse(c, src).text, /ran at tolerance 0.5, the plan's is 0.25: set plateau.tolerance to 0.5, or list a new optimization in runs/);
  assert.equal(reuse(c, src, { plateau: { neighbourhood: { dte: [30, 85] }, tolerance: 0.5 } }).code, 0);
  assert.match(plan(c, { ...PLAN, reused: [{ name: "dte best", kind: "scratch", sourceDd: src }] }).text, /scratch runs belong to its record and are not listed/);
});
