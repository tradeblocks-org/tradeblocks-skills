// Run budget over several run lists, the role blocks of step 1, forward hurdle, naive and selection-luck lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, rmSync } from "node:fs";
import { cli, caseFolders, startedCase, graded, readJson, writeJson, sha256, results, p1, STRONG, PLAN } from "./dd-helpers.mjs";
/** R12e: a frozen plan without reused sweeps, so an own optimization may sweep a plan axis. */
const noReuse = (c) => { writeJson(join(c.root, "p0.json"), { ...PLAN, reused: [] }); assert.equal(cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "p0.json")).code, 0); return c; };

const rr = (...a) => cli("dd-run-request.mjs", ...a);
const runList = (c, runs) => { writeJson(join(c.root, "runs.json"), runs); return rr("runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json")); };
const variant = (c, name, dte) => { const s = readJson(join(c.run, "author_base.settings.json")); s.legs[0].daysToExpiration = dte; writeJson(join(c.root, name), s); return join(c.root, name); };
const usage = (c, used = 10, limit = 100) => writeJson(join(c.dd, "oo-usage.json"), { backtests: { used, dailyLimit: limit, remaining: limit - used }, optimizations: { used: 1, dailyLimit: 20, remaining: 19 }, resetsAt: "2026-12-01T00:00:00-05:00" });

test("a second run list keeps the used runs in `used` and in the budget; the unused ones lapse", () => {
  const c = startedCase();
  assert.equal(runList(c, [1, 2, 3].map((i) => ({ name: `b${i}`, kind: "backtest", settingsFile: variant(c, `b${i}.json`, 30 + i) }))).code, 0);
  rr("approve", "--dd-folder", c.dd, "--ok", "yes b1 b2 b3");
  for (const n of ["b1", "b2"]) assert.equal(rr("may-run", "--dd-folder", c.dd, "--name", n).code, 0);
  const over = runList(c, [2, 3].map((i) => ({ name: `c${i}`, kind: "backtest", settingsFile: variant(c, `c${i}.json`, 40 + i) })));
  assert.equal(over.code, 1);
  assert.match(over.text, /more than 3 backtest runs, counting the 2 an earlier list used/);
  assert.match(runList(c, [{ name: "b1", kind: "backtest", settingsFile: variant(c, "x.json", 44) }]).text, /every run needs its own name/);
  assert.equal(runList(c, [{ name: "c1", kind: "backtest", settingsFile: variant(c, "c1.json", 41) }]).code, 0);
  assert.deepEqual(readJson(join(c.dd, "run-list.json")).used, ["b1", "b2"]);
  rr("approve", "--dd-folder", c.dd, "--ok", "yes c1");
  rr("may-run", "--dd-folder", c.dd, "--name", "c1");
  const { grade } = graded(c, { res: STRONG() });
  assert.equal(grade.runs.dd, 3);
  assert.deepEqual(grade.runs.listed.filter((r) => r.used).map((r) => r.name), ["b1", "b2", "c1"]);
  assert.match(runList(c, [{ name: "late", kind: "optimization", settingsFile: variant(c, "l.json", 35) }]).text, /frozen plan: .*dd-results\.json exists/);
  assert.equal(cli("dd-grade.mjs", "log", "--dd-folder", c.dd).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(c.log, "utf8").trim().split("\n").at(-1)).ooRuns, ["b1", "b2", "c1"]);
});

test("a scratch run or an optimization with a triage role's settings is refused", () => {
  const c = noReuse(startedCase());
  for (const [kind, file] of [["scratch", "author_base.settings.json"], ["optimization", "naive.settings.json"]]) {
    const r = runList(c, [{ name: kind, kind, settingsFile: join(c.run, file), ...(kind === "optimization" ? { axes: ["dte"] } : {}) }]);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /has the settings of the triage's/);
  }
});

test("no cost_2x -> the cost_2x excess (grade-A condition) is listed not run", () => {
  const c = startedCase((h) => { delete h.runs.cost_2x; });
  assert.ok(readJson(join(c.dd, "handover-check.json")).notRun.some((n) => n.item === "dsrExcessAtHurdleCost2x"));
  const { grade } = graded(c, { trackRecord: "audited", res: STRONG() });
  assert.equal(grade.notRun.filter((n) => n.item === "dsrExcessAtHurdleCost2x").length, 1);
});

test("the report states the runs per skill and the day's Option Omega limits; a list over what is left is refused", () => {
  const c = startedCase();
  runList(c, [{ name: "b1", kind: "backtest", settingsFile: variant(c, "b1.json", 31) }]);
  usage(c, 100, 100);
  assert.match(rr("approve", "--dd-folder", c.dd, "--ok", "yes").text, /needs 1 backtests, Option Omega has 0 left today \(100 of 100 used\)/);
  usage(c, 10, 100);
  assert.equal(rr("approve", "--dd-folder", c.dd, "--ok", "yes").code, 0);
  rr("may-run", "--dd-folder", c.dd, "--name", "b1");
  const { grade } = graded(c, { res: STRONG() });
  const report = readFileSync(join(c.dd, "report.md"), "utf8");
  assert.match(report, /triage \(reused, never rerun\): 4 backtests\n/);
  assert.match(report, /this DD: 1 run\(s\) used \(1 backtest\)/);
  assert.match(report, /10 of 100 backtests used today before the ok/);
  assert.ok(!grade.notRun.some((n) => n.item === "ooDailyLimit"));
  assert.ok(!graded(startedCase(), { res: STRONG() }).grade.notRun.some((n) => n.item === "ooDailyLimit"), "no OO run, nothing to state");
  const d = startedCase();
  runList(d, [{ name: "b1", kind: "backtest", settingsFile: variant(d, "b1.json", 31) }]);
  rr("approve", "--dd-folder", d.dd, "--ok", "yes");
  rr("may-run", "--dd-folder", d.dd, "--name", "b1");
  assert.match(graded(d, { res: STRONG() }).grade.notRun.find((n) => n.item === "ooDailyLimit").reason, /oo-usage\.json/);
});

test("an incubating outcome names the forward hurdle (step-1 PSR rule after MinTRL) and the ledger", () => {
  const { grade, page1 } = graded(startedCase(), { res: STRONG() });
  assert.equal(grade.outcome, "incubating");
  assert.deepEqual({ ...grade.forward, text: undefined }, { metric: "psrExcess", pass: ">= 0.95", afterSessions: 400, ledger: "forward-ledger.jsonl", text: undefined });
  assert.match(page1, /forward hurdle \(pre-registered\): psrExcess .* >= 0\.95 after 400 sessions/);
});

test("the naive/index line only when the PSR of the excess fails; a DSR-only fail reads selection luck at N", () => {
  const psrFail = results({ raw: p1({ psr: 0.999, dsr: { 140: 0.99 } }), excess: p1({ psr: 0.9, dsr: { 140: 0.5 } }) });
  const a = graded(startedCase(), { res: psrFail });
  assert.equal(a.grade.naiveLine, true);
  assert.match(a.page1, /Premium only/);
  const dsrOnly = results({ raw: p1({ psr: 0.999, dsr: { 140: 0.99 } }), excess: p1({ psr: 0.97, dsr: { 140: 0.4 } }) });
  const b = graded(startedCase(), { res: dsrOnly });
  assert.equal(b.grade.naiveLine, false);
  assert.match(b.page1, /Edge not distinguishable from selection luck at 140 trials: the DSR of the excess over naive is 0\.4/);
  assert.doesNotMatch(b.page1, /Premium only/);
});

test("robustness reports the triage's C6 worstStressLossInAvgMonths", () => {
  assert.ok(graded(startedCase(), { res: STRONG() }).grade.reported.includes("worst stress loss (triage C6 worstStressLossInAvgMonths): 2 average months"));
});

test("check needs each step-1 role block holding that run alone, with its daily log and trade count", () => {
  const check = (c) => rr("check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
  const c = caseFolders();
  rmSync(join(c.dd, "naive.tb-block.json"));
  assert.match(check(c).text, /naive run needs a block of its own for P1: import it with import_csv \(csvPath .*oo-captures\/[\w-]+\/tradelog\.csv, dailyLogPath/);
  for (const [edit, why] of [[(b) => { b.strategies.push("SYN author"); }, /not the cost_2x run "SYN author slip2x" alone/],
    [(b) => { b.dailyLogCount = 0; }, /has no daily log/], [(b) => { b.tradeCount = 299; }, /299 trades, the cost_2x capture 300/],
    [(b) => { b.dateRange.end = "2025-01-10"; }, /outside the run's range 2019-01-02 to 2024-12-31/]]) {
    const d = caseFolders(), f = join(d.dd, "cost_2x.tb-block.json"), b = readJson(f);
    edit(b); writeJson(f, b);
    assert.match(check(d).text, why);
  }
  const ok = caseFolders();
  assert.equal(check(ok).code, 0);
  const hc = readJson(join(ok.dd, "handover-check.json"));
  assert.equal(hc.roles.author_base.block, "syn-author_base");
  assert.equal(hc.verdictLog, ok.log);
});

test("a P1 answer from another block, capital or trial variance is refused", () => {
  const grade = (edit) => { const res = STRONG(); edit(res); return graded(startedCase(), { res }).g; };
  assert.match(grade((r) => { r.step1.raw.blockId = "dd-synthetic-block"; }).text, /not the author_base run "SYN author base-costs" in syn-author_base/);
  assert.match(grade((r) => { r.step1.excess.baselineBlockId = "syn-cost_2x"; }).text, /over the naive run "SYN author naive" in syn-naive/);
  assert.match(grade((r) => { r.step1.raw.capitalBasis = { mode: "fixed", amount: 50000 }; }).text, /amount:100000/);
  // the trial variance is the grade's, from the step-2 cells; P1 is asked with it
  assert.match(grade((r) => { r.step2.trialSharpeVariance = 0.0004; }).text, /step2.trialSharpeVariance 0.0004 is not 0.000452\d*, the variance of the daily Sharpe over those 40 cells: leave it out/);
  assert.match(grade((r) => { for (const k of ["raw", "excess"]) r.step1[k].trialSharpeVariance = 0.0004; }).text, /step1.raw used trialSharpeVariance 0.0004, the step-2 cells give 0.000452\d*: ask again passing it/);
  assert.equal(grade(() => {}).code, 0);
});

test("plan refuses a neighbourhood without the author cell or with an unknown axis", () => {
  const plan = (neighbourhood) => {
    const c = caseFolders();
    rr("check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
    rr("start", "--dd-folder", c.dd);
    writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 }); // the intake before the plan
    writeJson(join(c.root, "plan.json"), { ...PLAN, plateau: { neighbourhood } });
    return rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "plan.json"));
  };
  assert.match(plan({ dte: [45, 85] }).text, /dte \[45, 85\] does not contain the author cell \(author_base\.settings\.json: 30, 30\)/);
  assert.match(plan({ stop: [100, 300] }).text, /none\): centre the range on it, or drop the axis/);
  assert.match(plan({ delta: [10, 20] }).text, /axis "delta" is not one of dte, profitTarget, stop, entryTime/);
  assert.equal(plan({ dte: [21, 45], profitTarget: [25, 75], entryTime: ["10:00", "11:00"] }).code, 0);
});

test("log writes to the verdict log check stored; the plan sha join stays", () => {
  const c = startedCase();
  graded(c, { res: STRONG() });
  assert.equal(cli("dd-grade.mjs", "log", "--dd-folder", c.dd).code, 0);
  assert.equal(readFileSync(c.log, "utf8").trim().split("\n").length, 2);
  assert.equal(JSON.parse(readFileSync(c.log, "utf8").trim().split("\n")[1]).ddPlanSha256, sha256(join(c.dd, "dd-plan.json")));
});
