// Plan axes, scratch runs, step-4 summaries, the verdict log, the bar window.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, renameSync, copyFileSync } from "node:fs";
import { cli, caseFolders, startedCase, graded, readJson, writeJson, results, p1, STRONG, PLAN, stable, skill } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";
/** R12e: a frozen plan without reused sweeps, so an own optimization may sweep a plan axis. */
const noReuse = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); return c; };

const rr = (...a) => cli("dd-run-request.mjs", ...a);
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
const variant = (c, name, dte) => { const s = readJson(join(c.run, "author_base.settings.json")); s.legs[0].daysToExpiration = dte; writeJson(join(c.root, name), s); return join(c.root, name); };
const STABLE_TP = stable("profitTarget", [25, 50, 75], 50);
const AUDIT = toolAudit([toolTrade("worstDay"), toolTrade("bestDay")]);
/** STRONG with every plan axis (dte, profitTarget) judged and a fill audit that checked trades: grade A on an audited record. */
const gradeA = () => { const r = STRONG(); r.step1.excessCost2x = { ...r.step1.excess, blockId: "syn-cost_2x", strategy: "SYN author slip2x" }; r.step2.plateau.push(STABLE_TP); r.step3 = { fillAudit: AUDIT }; return atHurdle(r); };

test("every plan axis judged and an audit that checked trades -> grade A", () => {
  assert.equal(graded(startedCase(), { trackRecord: "audited", res: gradeA() }).grade.grade, "A");
});

test("a fill audit with 0 trades in the quote range checked nothing -> not run, no grade A", () => {
  const res = gradeA();
  res.step3.fillAudit = toolAudit([], { quoteRange: { from: "2025-01-02", through: "2025-06-30" }, tradesInQuoteRange: 0 });
  const { grade } = graded(startedCase(), { trackRecord: "audited", res });
  assert.equal(grade.grade, "B");
  assert.equal(grade.gradeA.fillAudit, false);
  assert.match(grade.notRun.find((n) => n.item === "fillAudit").reason, /checked no trade/);
});

test("a plan axis without a plateau verdict -> not run, no grade A; an axis outside the plan is refused", () => {
  const res = gradeA(); res.step2.plateau.pop();
  const { grade } = graded(startedCase(), { trackRecord: "audited", res });
  assert.equal(grade.grade, "B");
  assert.equal(grade.gradeA.plateauVerdictPresent, false);
  assert.match(grade.notRun.find((n) => n.item === "plateau profitTarget").reason, /plan neighbourhood axis profitTarget/);
  const extra = gradeA(); extra.step2.plateau.push({ ...STABLE_TP, axis: "stop" });
  const r = graded(startedCase(), { trackRecord: "audited", res: extra }).g;
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /axis "stop" is not in the frozen plan/);
});

test("a scratch run without its cell's settings file is refused; with the author_base settings too", () => {
  const c = startedCase();
  assert.match(runList(c, [{ name: "optimum check dte: centre", kind: "scratch" }]).text, /scratch "optimum check dte: centre" has no settingsFile/);
  assert.match(runList(c, [{ name: "centre", kind: "scratch", settingsFile: join(c.run, "author_base.settings.json") }]).text, /has the settings of the triage's author_base run/);
  assert.equal(runList(c, [{ name: "centre", kind: "scratch", settingsFile: variant(c, "centre.json", 35) }]).code, 0);
});

test("an optimization starts from the author_base settings (the swept fields as ranges in OO); other roles' settings refused", () => {
  const c = noReuse(startedCase());
  const ok = runList(c, [{ name: "dte sweep", kind: "optimization", settingsFile: join(c.run, "author_base.settings.json"), ranges: { dte: [21, 45] } }]);
  assert.equal(ok.code, 0, ok.text);
  assert.match(runList(c, [{ name: "n", kind: "optimization", settingsFile: join(c.run, "naive.settings.json"), axes: ["dte"] }]).text, /has the settings of the triage's naive run/);
});

test("the grade counts the plateau's cells into N itself; a typed count that differs is refused", () => {
  const { g, grade } = graded(startedCase(), { trackRecord: "audited", res: gradeA() });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.hurdleTrials, 141);
  const zero = results({ raw: p1({ psr: 0.999, dsr: { 100: 0.99 } }), excess: p1({ psr: 0.995, dsr: { 100: 0.98 } }), gridCells: 0 });
  assert.match(graded(startedCase(), { res: zero }).g.text, /step2.gridCells 0 is not the 40 unique cells/);
});

const S4 = JSON.parse(readFileSync(join(skill, "thresholds.json"), "utf8")).steps["4"].summaries;
const summary = (key) => ({ ...Object.fromEntries(Object.keys(S4[key].fields).map((f) => [f, 1])), ...(key === "monteCarlo" ? { resampleMethod: "marked-daily", initialCapital: 100000 } : {}) });

test("step 4 saves a compact summary per tool, the named fields only; a whole answer is refused (a missing field is not:", () => {
  const ok = gradeA(); ok.step4 = { ...ok.step4, monteCarlo: summary("monteCarlo"), drawdown: summary("drawdown") };
  assert.equal(graded(startedCase(), { trackRecord: "audited", res: ok }).g.code, 0);
  const whole = gradeA(); whole.step4 = { monteCarlo: { ...summary("monteCarlo"), percentileBands: { p5: 0.1 } } };
  assert.match(graded(startedCase(), { res: whole }).g.text, /step4\.monteCarlo has fields outside its summary \(percentileBands\)/);
  const part = gradeA(); const m = summary("drawdown"); delete m.durationDays; part.step4 = { drawdown: m };
  assert.equal(graded(startedCase(), { res: part }).g.code, 0);
  const none = graded(startedCase(), { res: gradeA() }).grade;
  assert.match(none.notRun.find((n) => n.item === "greeks").reason, /get_greeks_attribution/);
});

test("the plan's plateau tolerance defaults to the first value; a list is refused", () => {
  const c = startedCase();
  assert.equal(c.pl.code, 0, c.pl.text);
  const p = { ...PLAN, plateau: { neighbourhood: PLAN.plateau.neighbourhood } };
  writeJson(join(c.root, "p2.json"), p);
  assert.equal(rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p2.json")).code, 0);
  assert.equal(readJson(join(c.dd, "dd-plan.json")).plateau.tolerance, 0.25);
  writeJson(join(c.root, "p3.json"), { ...p, plateau: { ...p.plateau, tolerance: [0.25, 0.5] } });
  assert.match(rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p3.json")).text, /one plateau tolerance/);
});

test("check finds the triage's verdict log from the run folder (the one .jsonl holding the handover sha256)", () => {
  const c = caseFolders();
  const root = join(c.root, "lambo"), run = join(root, "runs", "r1");
  mkdirSync(join(root, "runs"), { recursive: true });
  renameSync(c.run, run); renameSync(c.log, join(root, "verdicts.jsonl"));
  writeFileSync(join(root, "other.jsonl"), "{}\n");
  const r = rr("check", "--run-folder", run, "--dd-folder", c.dd);
  assert.equal(r.code, 0, r.text);
  assert.equal(readJson(join(c.dd, "handover-check.json")).verdictLog, join(root, "verdicts.jsonl"));
  copyFileSync(join(root, "verdicts.jsonl"), join(root, "runs", "copy.jsonl"));
  assert.match(rr("check", "--run-folder", run, "--dd-folder", c.dd).text, /2 verdict logs hold the handover sha256 .*pass --verdict-log/);
});

test("a test DD logs into a copy in its folder, the line marked test; another log path is refused", () => {
  const c = startedCase();
  graded(c, { res: STRONG() });
  const copy = join(c.root, "copy.jsonl"); copyFileSync(c.log, copy);
  assert.match(cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--verdict-log", copy).text, /is not the triage's verdict log check read .*a test DD passes --test/);
  const t = cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--test");
  assert.equal(t.code, 0, t.text);
  assert.equal(JSON.parse(readFileSync(join(c.dd, "verdict-log.test.jsonl"), "utf8").trim().split("\n").at(-1)).test, true);
  assert.equal(readFileSync(c.log, "utf8").trim().split("\n").length, 1, "the real log is untouched");
});

test("0009 answer, no quotes: quoteRange null and an empty sample -> the audit is listed not run with the tool's reason", () => {
  const res = gradeA();
  res.step3.fillAudit = { ...AUDIT, quoteRange: null, tradesInQuoteRange: 0, sample: [], notRunReason: "no quotes for SPX in SPX" };
  const { g, grade } = graded(startedCase(), { trackRecord: "audited", res });
  assert.equal(g.code, 0, g.text);
  assert.equal(grade.grade, "B");
  assert.match(grade.notRun.find((n) => n.item === "fillAudit").reason, /no quotes for SPX/);
});

test("page 1 lists flagged artifacts with their P/L share; page 2 prints the audit counts, not the sample", () => {
  const res = gradeA();
  res.step3.fillAudit = toolAudit([toolTrade("worstDay", { pl: 40000, artifacts: [{ at: "exit", leg: "BACK", why: ["width 1120.00 is 175.0% of the mid 640.00"] }] }), toolTrade("bestDay")], { notCheckedShare: 0 });
  const c = startedCase();
  const hcf = join(c.dd, "handover-check.json"), hc = readJson(hcf);
  writeJson(hcf, { ...hc, costNetPl: { ...hc.costNetPl, base: 200000 } });
  const { grade, page1 } = graded(c, { trackRecord: "audited", res });
  assert.match(page1, /## Fill artifacts\n- 2022-11-04 to 2022-12-02 at exit, P\/L 40000 = 20\.0% of the run's net P\/L 200000\.00: BACK width 1120.00/);
  const page2 = readFileSync(join(c.dd, "report.md"), "utf8").split("<!-- page 2 -->")[1];
  assert.match(page2, /counts: \{"sampled":2,"quoted":2,"notQuoted":0,"artifacts":1\}/);
  assert.doesNotMatch(page2, /drawnAs|midJumpVsPrevMinute/);
  assert.equal(grade.fillArtifacts[0].plShare, 0.2);
  const none = graded(startedCase(), { trackRecord: "audited", res: gradeA() }).page1;
  assert.match(none, /## Fill artifacts\n- none flagged/);
  const unknown = graded(startedCase(), { trackRecord: "audited", res }).page1;
  assert.match(unknown, /P\/L 40000, share unknown \(no net P\/L of the run in the triage\)/);
});

test("alpha and regime on the window with underlying bars; the report names it, the rest of the record is listed not run", () => {
  const res = gradeA(), w = { from: "2022-01-03", through: "2024-12-31" };
  res.step4 = { alpha: { ...summary("alpha"), window: w }, regime: { ...summary("regime"), window: w } };
  const { grade, page1 } = graded(startedCase(), { trackRecord: "audited", res });
  for (const k of ["alpha", "regime"]) {
    assert.match(grade.notRun.find((n) => n.item === `${k} partial`).reason, /2019-01-02 to 2022-01-02: no daily return of the underlying/);
    assert.ok(grade.reported.includes(`${k} on the window 2022-01-03 to 2024-12-31 (record 2019-01-02 to 2024-12-31)`));
  }
  assert.match(page1, /step 4 alpha partial/);
  const full = gradeA(); full.step4 = { alpha: { ...summary("alpha"), window: { from: "2019-01-02", through: "2024-12-31" } } };
  assert.ok(!graded(startedCase(), { res: full }).grade.notRun.some((n) => /partial/.test(n.item)));
  const bad = gradeA(); bad.step4 = { regime: { ...summary("regime"), window: null } };
  assert.match(graded(startedCase(), { res: bad }).g.text, /step4\.regime\.window/);
});
