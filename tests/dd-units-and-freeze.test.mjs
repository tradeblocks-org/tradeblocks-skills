// One unit per axis, the gross artifact share, the stable region and its tolerance, opening the results freezes the plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, sha256, STRONG, PLAN, thresholds, stable, record, reusedOf, skill } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
/** R12e: a frozen plan without reused sweeps, so an own optimization may sweep a plan axis. */
const noReuse = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); return c; };

const rr = (...a) => cli("dd-run-request.mjs", ...a);
const plan = (c, draft) => { writeJson(join(c.root, "p.json"), draft); return rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json")); };
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
const AUDIT = toolAudit(["worstDay", "bestDay"].map((drawnAs, i) => toolTrade(drawnAs, { dateOpened: `2022-11-0${4 + i}` })));
const STABLE_TP = stable("profitTarget", [25, 50, 75], 50);
const gradeA = () => { const r = STRONG(); r.step1.excessCost2x = { ...r.step1.excess, blockId: "syn-cost_2x", strategy: "SYN author slip2x" }; r.step2.plateau.push(STABLE_TP); r.step3 = { fillAudit: structuredClone(AUDIT) }; return atHurdle(r); };
const withNetPl = (c, base) => { const f = join(c.dd, "handover-check.json"), hc = readJson(f); writeJson(f, { ...hc, costNetPl: { ...hc.costNetPl, base } }); return c; };

test("plan and runs read entryTime in one unit (\"HH:MM\"); a refusal names it", () => {
  const c = startedCase(), base = join(c.run, "author_base.settings.json");
  const draft = (et) => ({ ...PLAN, plateau: { ...PLAN.plateau, neighbourhood: { ...PLAN.plateau.neighbourhood, entryTime: et } } });
  assert.match(plan(c, draft([600, 660])).text, /entryTime \[600, 660\]: give \[low, high\] as "HH:MM"/);
  assert.equal(plan(c, draft(["10:00", "11:00"])).code, 0, "the author cell 10:30 lies inside");
  assert.match(plan(c, draft(["10:45", "11:00"])).text, /does not contain the author cell/);
  assert.equal(plan(c, draft(["10:00", "11:00"])).code, 0);
  // runs copies the axis's range from the plan, in the plan's unit
  assert.equal(runList(c, [{ name: "et", kind: "optimization", settingsFile: base, axes: ["entryTime"] }]).code, 0);
  assert.deepEqual(readJson(join(c.dd, "run-list.json")).runs[0].ranges, { entryTime: ["10:00", "11:00"] });
});

test("an optimization sweeps the plan's neighbourhood of its axis, whatever range is typed", () => {
  const c = noReuse(startedCase()), base = join(c.run, "author_base.settings.json");
  assert.equal(runList(c, [{ name: "dte", kind: "optimization", settingsFile: base, ranges: { dte: [30, 90] } }]).code, 0);
  assert.deepEqual(readJson(join(c.dd, "run-list.json")).runs[0].ranges, { dte: [21, 59] });
  const rl = readJson(join(skill, "templates", "run-list.json")), pl = readJson(join(skill, "templates", "dd-plan.json"));
  assert.ok(rl[0].axes.every((k) => k in pl.plateau.neighbourhood), "the two templates agree");
});

test("the artifact share is gross: |P/L| of every flagged trade, nothing cancels", () => {
  const wide = { at: "exit", leg: "BACK", why: ["width 1120.00 is 175.0% of the mid 640.00"] };
  const r = gradeA();
  r.step3.fillAudit = toolAudit(AUDIT.sample.map((t, i) => ({ ...t, pl: [15000, -6000][i], timeOpened: `10:0${i}:00`, artifacts: [wide] })));
  const g = graded(withNetPl(startedCase(), 100000), { trackRecord: "audited", res: r }).grade;
  assert.equal(g.metrics.fillArtifactPlShare, 0.21, "15 000 + 6 000 over 100 000");
  assert.equal(g.grade, "C");
});

// Shaped like a real calendar's DTE sweep: the best cell 70; at 0.25 the region is [60, 80] (vendor cell
// 60 on its edge: slope), at 0.5 it is [30, 80] (stable). A region at a local high ([40, 65]) changes nothing.
const GRID = [30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85];
const SHARPE = Object.fromEntries(GRID.map((x, i) => [x, [0.42, 0.4, 0.43, 0.46, 0.5, 0.49, 0.53, 0.57, 0.69, 0.64, 0.53, -2.05][i]]));
const sweep = (over = {}) => ({ axis: "dte", pattern: "stable", grid: GRID, sharpe: SHARPE, vendorCell: 60, ...record("dte", "stable"), ...over });
const sweepCase = (p) => {
  const c = startedCase();
  plan(c, { ...PLAN, plateau: { ...PLAN.plateau, neighbourhood: { dte: [30, 85] } }, reused: reusedOf(c.root, { dte: [30, 85] }) });
  const r = atHurdle(STRONG(), 112); r.step2 = { plateau: [p] }; // N = 100 + 12 cells
  return graded(c, { res: r });
};

test("the stable region is anchored at the axis's global best cell; the report shows the tolerance sensitivity", () => {
  const { g, grade, page1 } = sweepCase(sweep());
  assert.equal(g.code, 0, g.text);
  assert.ok(grade.rejectReasons.includes("vendorCellLabel"), "DTE 60 on the edge of [60, 80] at 0.25");
  const s = grade.plateauSensitivity.find((x) => x.axis === "dte");
  assert.deepEqual(s.at.map((x) => [x.tolerance, x.label, x.region]), [[0.25, "slope", [60, 80]], [0.5, "plateau", [30, 80]]]);
  assert.match(page1, /dte: slope at the plan tolerance 0.25 \(region 60 to 80\); plateau at 0.5 \(region 30 to 80\): the verdict flips at 0.5/);
  // a typed region decides nothing and is not read
  assert.deepEqual(sweepCase(sweep({ region: [40, 65] })).grade.plateauSensitivity[0].at[0].region, [60, 80]);
  assert.match(sweepCase(sweep({ grid: GRID.slice(1), sharpe: SHARPE })).g.text, /grid runs 35 to 85, the plan neighbourhood dte is \[30, 85\]/);
});

// Reuse and the record from the source DD are tested in dd-reused-sweeps.test.mjs.

test("no portfolio block in the intake -> step 5 listed not run by the grade", () => {
  const { grade } = graded(startedCase(), { res: STRONG() });
  assert.match(grade.notRun.find((n) => n.item === "portfolioFit").reason, /no portfolio block in the intake/);
});

test("results opens dd-results.json with the plan's sha256 after the plan; the plan is frozen from then", () => {
  const c = startedCase();
  const r = rr("results", "--dd-folder", c.dd);
  assert.equal(r.code, 0, r.text);
  const res = readJson(join(c.dd, "dd-results.json"));
  assert.equal(res.ddPlanSha256, sha256(join(c.dd, "dd-plan.json")));
  assert.ok(Date.parse(res.openedAt) > 0);
  assert.deepEqual(Object.keys(res.step4), Object.keys(thresholds.steps["4"].summaries));
  assert.match(plan(c, PLAN).text, /dd-plan.json is frozen/);
  assert.match(rr("results", "--dd-folder", c.dd).text, /already exists/);
  const c2 = noReuse(startedCase());
  runList(c2, [{ name: "opt", kind: "optimization", settingsFile: join(c2.run, "author_base.settings.json"), ranges: { dte: [21, 45] } }]);
  assert.match(rr("results", "--dd-folder", c2.dd).text, /run list is not approved/);
  assert.ok(!existsSync(join(c2.dd, "dd-results.json")));
});

test("the plan template carries tolerance, dteLeg and reused", () => {
  const p = readJson(join(skill, "templates", "dd-plan.json"));
  assert.ok("tolerance" in p.plateau && "dteLeg" in p.plateau && Array.isArray(p.reused));
});
