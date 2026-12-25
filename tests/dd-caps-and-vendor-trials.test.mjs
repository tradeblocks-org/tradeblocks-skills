// Audit identity, artifact cap, vendor trials from the intake, the swept leg, Greeks and Monte Carlo rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, copyFileSync, existsSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, sha256, STRONG, PLAN, thresholds, openResults, stable, reusedOf, skill } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
/** R12e: a frozen plan without reused sweeps, so an own optimization may sweep a plan axis. */
const noReuse = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); return c; };

const rr = (...a) => cli("dd-run-request.mjs", ...a);
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
const finding = { at: "entry", leg: "L", bid: 10, ask: 10.2, mid: 10.1, midJumpVsPrevMinute: 0 };
const AUDIT = toolAudit(["worstDay", "bestDay"].map((drawnAs, i) => toolTrade(drawnAs, { dateOpened: `2022-11-0${4 + i}` })));
const STABLE_TP = stable("profitTarget", [25, 50, 75], 50);
const gradeA = () => { const r = STRONG(); r.step1.excessCost2x = { ...r.step1.excess, blockId: "syn-cost_2x", strategy: "SYN author slip2x" }; r.step2.plateau.push(STABLE_TP); r.step3 = { fillAudit: structuredClone(AUDIT) }; return atHurdle(r); };
const S4 = thresholds.steps["4"].summaries;
const summary = (key, over = {}) => ({ ...Object.fromEntries(Object.keys(S4[key].fields).map((f) => [f, 1])), ...over });
const withNetPl = (c, base) => { const f = join(c.dd, "handover-check.json"), hc = readJson(f); writeJson(f, { ...hc, costNetPl: { ...hc.costNetPl, base } }); return c; };

test("grade A inputs still grade A", () => {
  const { g, grade } = graded(startedCase(), { trackRecord: "audited", res: gradeA() });
  assert.equal(grade?.grade, "A", g.text);
  assert.equal(grade.gradeA.plateauVerdictPresent, true, "the key says a verdict is present, not that it passed");
});

test("a fill audit of another block, strategy or sample rule is refused, naming the realistic role block", () => {
  for (const over of [{ blockId: "syn-naive", strategy: "SYN author naive" }, { sampleRule: { seed: 1, random: 0, worstDays: 1, bestDays: 1 } }, { tolerancePerShare: 0.5 }]) {
    const res = gradeA(); Object.assign(res.step3.fillAudit, over);
    const { g } = graded(startedCase(), { trackRecord: "audited", res });
    assert.equal(g.code, 1, g.text);
    assert.match(g.text, /call audit_fills again on the realistic role block syn-author_base/);
  }
});

test("log --test naming the real verdict log still writes only the copy in the DD folder", () => {
  const c = startedCase();
  graded(c, { res: STRONG() });
  const before = sha256(c.log);
  const r = cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--test", "--verdict-log", c.log);
  assert.equal(r.code, 0, r.text);
  assert.equal(sha256(c.log), before);
  assert.match(r.text, /verdict-log\.test\.jsonl/);
});

test("an optimization of the author_base settings without ranges on a plan axis is a rerun -> refused", () => {
  const c = noReuse(startedCase()), base = join(c.run, "author_base.settings.json");
  assert.match(runList(c, [{ name: "opt", kind: "optimization", settingsFile: base }]).text, /axes \[\] must name plan axes .* is a rerun of its settings/);
  assert.match(runList(c, [{ name: "opt", kind: "optimization", settingsFile: base, ranges: { stop: [1, 2] } }]).text, /must name plan axes/);
  assert.match(runList(c, [{ name: "opt", kind: "optimization", axes: ["dte"] }]).text, /optimization "opt" has no settingsFile/);
  assert.match(runList(c, [{ name: "opt", kind: "optimization", settingsFile: base, ranges: {} }]).text, /is a rerun of its settings/);
  const ok = runList(c, [{ name: "opt", kind: "optimization", settingsFile: base, ranges: { dte: [45, 21] } }]);
  assert.equal(ok.code, 0, ok.text);
  assert.deepEqual(readJson(join(c.dd, "run-list.json")).runs[0].ranges, { dte: [21, 59] }, "the range is the plan's, whatever was typed");
});

// a vendor cell on the region's edge -> slope; one inside it, off-centre -> stable (synthetic grids).
// regions set from the cells' Sharpe: DTE [50, 70] around 60, TP [15, 75] around 45 (tolerance 0.25)
const lift = (grid, lo, hi, best) => Object.fromEntries(grid.map((x) => [x, x === best ? 1 : x >= lo && x <= hi ? 0.8 : 0.5]));
const DTE_GRID = [20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75], TP_GRID = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75];
const DTE = stable("dte", DTE_GRID, 50, lift(DTE_GRID, 50, 70, 60));
const TP = stable("profitTarget", TP_GRID, 25, lift(TP_GRID, 15, 75, 45));
const plateauOnly = (...axes) => {
  const c = startedCase(), r = atHurdle(STRONG(), 126); r.step2 = { plateau: axes }; // N = 100 + 12 + 15 - 1 cells
  // the grids span the plan neighbourhood
  const neighbourhood = { dte: [20, 75], profitTarget: [5, 75] };
  writeJson(join(c.root, "p.json"), { ...PLAN, plateau: { ...PLAN.plateau, neighbourhood }, reused: reusedOf(c.root, neighbourhood) });
  rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json"));
  return graded(c, { res: r }).grade;
};

test("stable needs the vendor cell inside the region and >= 1 grid step from both edges, else slope", () => {
  assert.ok(plateauOnly(DTE, TP).rejectReasons.includes("vendorCellLabel"), "DTE 50 on the edge of [50, 70] is a slope");
  const tp = plateauOnly({ ...DTE, vendorCell: 55 }, TP);
  assert.ok(!tp.rejectReasons.includes("vendorCellLabel"), "TP 25 inside [15, 75], 2 steps from the edge, is a plateau (4 steps from the centre)");
  assert.equal(tp.metrics.vendorCellLabel, "plateau");
  assert.ok(plateauOnly({ ...DTE, vendorCell: 55 }, { ...TP, vendorCell: 75 }).rejectReasons.includes("vendorCellLabel"), "the upper edge too");
});

test("flagged fill artifacts carrying >= 10 % of the realistic run's net P/L cap the grade at C", () => {
  const wide = { at: "exit", leg: "BACK", why: ["width 1120.00 is 175.0% of the mid 640.00", "mid moved 740.0% against the minute before"] };
  const flagged = (pl) => { const r = gradeA(); r.step3.fillAudit = toolAudit([AUDIT.sample[0], { ...AUDIT.sample[1], pl, artifacts: [wide, { ...wide, at: "entry" }] }]); return r; };
  const big = graded(withNetPl(startedCase(), 200000), { trackRecord: "audited", res: flagged(41800) }).grade;
  assert.equal(big.grade, "C");
  assert.equal(big.metrics.fillArtifactPlShare, 0.209, "a trade with two flagged fills counts once");
  assert.match(big.caps.find((c) => c.id === "fillArtifacts").reason, /fillArtifactPlShare 0.209 >= 0.1/);
  const small = graded(withNetPl(startedCase(), 200000), { trackRecord: "audited", res: flagged(18000) }).grade;
  assert.equal(small.grade, "A");
  const unknown = graded(startedCase(), { trackRecord: "audited", res: flagged(18000) }).grade;
  assert.equal(unknown.grade, "C", "artifacts with no net P/L of the run cap like a share over the line");
  assert.ok(unknown.notRun.some((n) => n.item === "fillArtifactPlShare"));
});

test("plan takes vendor trials from the intake: unknown -> 100 assumed; no answer is refused", () => {
  const planWith = (intake) => {
    const c = startedCase();
    writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", ...intake });
    writeJson(join(c.root, "p.json"), { ...PLAN, vendorTrials: 1, reused: c.reused });
    return { c, r: rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")) };
  };
  const ok = planWith({ vendorTrials: null });
  assert.equal(ok.r.code, 0, ok.r.text);
  assert.deepEqual([readJson(join(ok.c.dd, "dd-plan.json")).vendorTrials, readJson(join(ok.c.dd, "dd-plan.json")).vendorTrialsAssumed], [100, true]);
  openResults(ok.c, STRONG());
  assert.equal(cli("dd-grade.mjs", "grade", "--dd-folder", ok.c.dd).code, 0);
  assert.equal(readJson(join(ok.c.dd, "grade.json")).hurdleTrials, 140);
  assert.match(planWith({}).r.text, /ask the user how many variants the vendor tried/);
  assert.ok("vendorTrials" in readJson(join(skill, "templates", "intake.json")), "the intake template asks for it");
});

test("a calendar's DTE axis names the swept leg; its range must hold that leg's DTE", () => {
  const c = startedCase(), f = join(c.run, "author_base.settings.json"), s = readJson(f);
  s.legs[1].daysToExpiration = 90; writeJson(f, s);
  const plan = (pl) => { writeJson(join(c.root, "p.json"), { ...PLAN, plateau: { ...PLAN.plateau, ...pl } }); return rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")); };
  assert.match(plan({}).text, /legs have DTEs 30, 90; name the swept leg as plateau.dteLeg/);
  assert.match(plan({ dteLeg: 1 }).text, /does not contain the author cell .*: 90/);
  assert.equal(plan({ dteLeg: 0 }).code, 0);
});

test("gridCells counting the vendor cell once per axis is refused (the grade counts unique cells)", () => {
  const r = gradeA(); r.step2.gridCells = 6; r.step2.plateau = [stable("dte", [21, 35, 59], 35), STABLE_TP];
  assert.match(graded(startedCase(), { res: r }).g.text, /step2.gridCells 6 is not the 5 unique cells of the step-2 optimizations \(the vendor cell once\): leave gridCells out/);
  r.step2.gridCells = 5;
  for (const k of ["raw", "excess", "excessCost2x"]) r.step1[k].dsr[105] = r.step1[k].dsr[140];
  assert.equal(graded(startedCase(), { res: r }).g.code, 0);
});

test("Greeks share reported, below 50 % not run; one regime item; Monte Carlo on the marked daily log", () => {
  const r = gradeA();
  r.step4 = { greeks: summary("greeks", { tradesDecomposed: 57, tradesTotal: 338 }), monteCarlo: summary("monteCarlo", { resampleMethod: "marked-daily", initialCapital: 100000 }),
    regime: summary("regime", { tradesTotal: 338, tradesMatched: 235, window: { from: "2022-01-03", through: "2024-12-31" } }) };
  const { grade } = graded(startedCase(), { res: r });
  assert.ok(grade.reported.includes("greeks: 57 of 338 trades decomposed (16.9%)"));
  assert.ok(grade.reported.some((x) => /^monteCarlo basis: marked-daily .*start capital 100000/.test(x)), "the report states the Monte Carlo basis");
  assert.match(grade.notRun.find((n) => n.item === "greeks partial").reason, /below 50%/);
  const reg = grade.notRun.filter((n) => /regime/.test(n.item));
  assert.equal(reg.length, 1, JSON.stringify(reg));
  assert.match(reg[0].reason, /2019-01-02 to 2022-01-02: .*; 103 of 338 trades unmatched/);
  r.step4.greeks.tradesDecomposed = 300;
  assert.ok(!graded(startedCase(), { res: r }).grade.notRun.some((n) => n.item === "greeks partial"));
  r.step4.monteCarlo.resampleMethod = "trades";
  assert.match(graded(startedCase(), { res: r }).g.text, /run run_monte_carlo again with resampleMethod "marked-daily" and initialCapital 100000/);
});

test("a DD with no new runs grades without run-list.json and states 0 runs", () => {
  const c = startedCase();
  const { g } = graded(c, { res: STRONG() });
  assert.equal(g.code, 0, g.text);
  assert.ok(!existsSync(join(c.dd, "run-list.json")));
  assert.match(readFileSync(join(c.dd, "report.md"), "utf8"), /this DD: 0 run\(s\) used \(none\)/);
});

test("grade A needs at least half of the fill-audit sample checked: 1 of 48 is not enough, exactly half is", () => {
  const withCounts = (sampled, quoted) => {
    const r = gradeA(), { sample, ...head } = r.step3.fillAudit;
    r.step3.fillAudit = { ...head, artifacts: [], counts: { sampled, quoted, notQuoted: sampled - quoted, outsideQuotes: 0, artifacts: 0, settledExits: 0 } };
    const { g, grade } = graded(startedCase(), { trackRecord: "audited", res: r });
    assert.equal(g.code, 0, g.text);
    return grade;
  };
  const few = withCounts(48, 1);
  assert.equal(few.gradeA.fillAudit, false);
  assert.equal(few.grade, "B");
  assert.match(few.notRun.find((n) => n.item === "fillAuditNoLegQuotes").reason, /47 of 48 .*only 2\.1% checked, grade A needs at least 50%/);
  assert.equal(withCounts(48, 23).gradeA.fillAudit, false);
  const half = withCounts(48, 24);
  assert.equal(half.gradeA.fillAudit, true);
  assert.equal(half.grade, "A");
  assert.doesNotMatch(half.notRun.find((n) => n.item === "fillAuditNoLegQuotes").reason, /grade A needs/);
});
