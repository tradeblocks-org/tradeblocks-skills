// The second stage (triage-stage2.mjs): the plan, C11-C13, the verdict of both stages and the overview with it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { main as overview } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-overview.mjs";
import { plan, sweeps, verdict } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-stage2.mjs";
import { run } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";
import { BASE_COSTS, fixtures, skill, thresholds } from "./triage-helpers.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "stage2-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const leg = (id, buySell, dte, over = {}) => ({ id, type: "Put", buySell, quantity: 1, daysToExpiration: dte, metricType: buySell === "Sell" ? "Delta" : "ChildLeg", ...(buySell === "Sell" ? { delta: 30 } : { parentId: "s", childMetricType: "ParentOffset", parentStrikeOffset: -50 }), ...over });
const settings = (over = {}, exit = {}) => ({ underlying: "SPX", rangeStart: "2022-06-06", rangeEnd: "2025-12-29", startingFunds: 100000, entryTime: "10:00:00", weeklyEntries: ["Monday"], allocationPercentage: 0, maxContractsPerTrade: 1,
  legs: [leg("s", "Sell", 7), leg("b", "Buy", 7)], exitConditions: [{ id: "e", legIds: ["s", "b"], maxProfit: 50, profitType: "Percentage", ...exit }], ...BASE_COSTS, ...over });

/** The run folder of A3 (stage 1: continue) with its verdict written; `change` edits the check results. */
function folder(name = "A3", change = () => {}) {
  const dir = mkdtempSync(join(ROOT, "f-"));
  cpSync(join(fixtures, name), dir, { recursive: true });
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8")), write = (f, x) => writeFileSync(join(dir, f), JSON.stringify(x));
  const cr = read("check-results.json");
  change(cr);
  write("check-results.json", cr);
  write("author.settings.json", settings());
  write("naive.settings.json", settings({}, { maxProfit: null }));
  run(["--results", join(dir, "check-results.json")]);
  return { dir, read, write };
}

const sweepOf = (path, own, step, ownProfit, others) => {
  const values = others.length === 2 ? [own - step, own, own + step] : [own - 2 * step, own - step, own, own + step, own + 2 * step];
  const cells = values.map((value) => ({ coordinate: [{ parameterPath: path, value }], profit: value === own ? ownProfit : others.shift() }));
  return { optimizationId: path, dimensions: [{ parameterPath: path, label: path }], cells, totalCount: cells.length };
};
/** Answers of a strategy that passes everything; `over` replaces single ones. */
function answers(f, over = {}) {
  const h = f.read("handover.json"), rr = f.read("run-request.json"), net = f.read("check-results.json").netPl.author, strategy = h.runs.author.label;
  const series = { strategy, seriesSource: "dailyLog", capitalBasis: { mode: "fixed", amount: rr.returnBasis.startingFunds } };
  return {
    authorTrials: null,
    fillAudit: { strategy, counts: { sampled: 50, quoted: 50, outsideQuotes: 0, artifacts: 0 }, sample: [], tradesInRecord: 180, tradesInQuoteRange: 180 },
    alpha: { ...series, benchmark: { ticker: "SPX" }, window: { ...rr.range }, alphaUsdPerDay: 10, alpha: { se: 0.00002, p: 0.001 }, beta: { estimate: 0.1 } },
    drawdowns: { realistic: { filters: { strategy }, drawdownPeriod: { maxDrawdown: 500 } }, naive: { filters: { strategy: h.runs.naive.label }, drawdownPeriod: { maxDrawdown: 2000 } } },
    weekdays: [{ weekday: 1, trades: 180, netPl: net }, { weekday: 3, trades: 170, netPl: -300 }],
    sharpe: { ...series, baselineStrategy: h.runs.naive.label, window: { ...rr.range }, psr: 0.99999 },
    sweeps: [sweepOf("legs.0.delta", 30, 3, net, [1, 1, 1, 1]), sweepOf("exitConditions.0.maxProfit", 50, 5, net, [1, 1, 1, 1])],
    ...over,
  };
}
const judge = (f, over) => { plan(f.dir); f.write("stage2-results.json", answers(f, over)); return verdict(f.dir); };

test("the plan: finished arguments and at most two sweeps, two steps around the author's value", () => {
  const f = folder(), p = plan(f.dir);
  assert.equal(p.calls.get_sharpe_inference.baseline.strategy, f.read("handover.json").runs.naive.label);
  assert.deepEqual(p.calls.get_benchmark_alpha.coverage, f.read("run-request.json").range);
  assert.equal(p.calls.audit_fills.minCheckedShare, undefined);
  assert.deepEqual(p.optimizations.sweeps.map((s) => s.dimension), [{ parameterPath: "legs.0.delta", start: 24, step: 3, end: 36 }, { parameterPath: "exitConditions.0.maxProfit", start: 40, step: 5, end: 60 }]);
  assert.deepEqual(p.optimizations.skipped.map((s) => s.setting), ["days to expiration", "end of the opening range", "length of the moving average", "entry time"]);
});

test("a sweep stays inside what the strategy allows: the front leg of a calendar below the back leg, a lone entry time in Option Omega's window", () => {
  const cal = settings({ legs: [leg("s", "Sell", 60, { metricType: "StrikeOffset" }), leg("b", "Buy", 66)], entryTime: "15:40:00" }, { maxProfit: null });
  assert.deepEqual(sweeps(cal).sweeps.map((s) => s.dimension), [{ parameterPath: "entryTime", start: 910, step: 15, end: 955 }]);
  assert.match(sweeps(cal).skipped[0].reason, /no step of 6 to both sides of 60/);
  const wide = settings({ legs: [leg("s", "Sell", 60, { metricType: "StrikeOffset" }), leg("b", "Buy", 90)] });
  assert.deepEqual(sweeps(wide).sweeps[0].dimension, { parameterPath: "legs.0.daysToExpiration", start: 48, step: 6, end: 72 });
  assert.match(sweeps(settings({ additionalEntryTimes: ["11:00:00"] })).skipped.at(-1).reason, /several entry times/);
});

test("the plan varies the filters that choose the days: the opening range and the moving average", () => {
  const p = settings({ entryTime: null, useFloatingEntryTime: true, minEntryTime: "10:31:00", maxEntryTime: "13:00:00", useOpeningRangeBreakout: true, openingRangeBreakoutEndTime: "10:30:00", entrySmaCondition: "AboveSma", entrySmaLength: 9 }, { maxProfit: null });
  assert.deepEqual(sweeps(p).sweeps.map((s) => s.dimension), [{ parameterPath: "legs.0.delta", start: 24, step: 3, end: 36 }, { parameterPath: "openingRangeBreakoutEndTime", start: 600, step: 15, end: 660 }]);
  p.legs[0].metricType = "StrikeOffset";
  assert.deepEqual(sweeps(p).sweeps[1].dimension, { parameterPath: "entrySmaLength", start: 7, end: 20 });
});

test("stage 2 is refused after a reject and after a stop at C3", () => {
  assert.throws(() => plan(folder("A2").dir), /^Error: NO_STAGE2: stage 1 rejected/);
  assert.throws(() => plan(folder("A5").dir), /^Error: NO_STAGE2/);
  assert.throws(() => plan(mkdtempSync(join(ROOT, "empty-"))), /^Error: NOT_READY: handover\.json/);
});

test("everything passes: continue; handover.json is not touched; the log gets one stage-2 line", () => {
  const f = folder(), before = readFileSync(join(f.dir, "handover.json"), "utf8");
  plan(f.dir);
  f.write("stage2-results.json", answers(f));
  const log = join(f.dir, "log.jsonl"), r = verdict(f.dir, log);
  assert.deepEqual([r.stage1, r.verdict, r.notTested], ["continue", "continue", []]);
  // The cells of our own sweeps are no tries of the author.
  assert.equal(r.checks.C13.metrics.trials, 100);
  assert.equal(readFileSync(join(f.dir, "handover.json"), "utf8"), before);
  assert.equal(JSON.parse(readFileSync(log, "utf8")).stage, 2);
});

test("C13: likely luck is a caution, never a reject; the author's own number of variants replaces the assumed one", () => {
  const f = folder(), at = (psr, over = {}) => judge(f, { sharpe: { ...answers(f).sharpe, psr }, ...over });
  assert.deepEqual([at(0.5).checks.C13.outcome, at(0.5).verdict], ["cap", "unclear"]);
  assert.equal(at(0.999).checks.C13.outcome, "cap");
  assert.equal(at(0.999, { authorTrials: 5 }).checks.C13.outcome, "pass");
  assert.ok(Math.abs(at(0.999).checks.C13.metrics.luckP - (1 - 0.999 ** 100)) < 1e-12);
  assert.throws(() => at(0.999, { authorTrials: undefined }), /BAD_RESULTS: authorTrials/);
});

test("C13: most neighbour settings losing money rejects, half of them does not", () => {
  const f = folder(), net = f.read("check-results.json").netPl.author;
  const at = (a, b) => judge(f, { sweeps: [sweepOf("legs.0.delta", 30, 3, net, a), sweepOf("exitConditions.0.maxProfit", 50, 5, net, b)] });
  assert.equal(at([-1, -1, 1, 1], [-1, -1, 1, 1]).verdict, "continue");
  const r = at([-1, -1, -1, 1], [-1, -1, 1, 1]);
  assert.deepEqual([r.verdict, r.failing, r.checks.C13.metrics.losingNeighbours], ["reject", ["C13"], 5]);
});

test("C13: a neighbour that failed or never traded does not count", () => {
  const f = folder(), net = f.read("check-results.json").netPl.author, s = sweepOf("legs.0.delta", 30, 3, net, [1, 1, 1, 1]);
  // One failed, one never traded: neither gains nor loses.
  s.cells[0].profit = null;
  Object.assign(s.cells[1], { profit: 0, numberOfTrades: 0 });
  const r = judge(f, { sweeps: [s, sweepOf("exitConditions.0.maxProfit", 50, 5, net, [1, 1, 1, 1])] }).checks.C13.metrics;
  assert.deepEqual([r.neighbours, r.losingNeighbours, r.trials], [6, 0, 100]);
});

test("C13: a sweep from another backtest, a cut one or one that was not planned is refused", () => {
  const f = folder(), net = f.read("check-results.json").netPl.author, one = (o) => () => judge(f, { sweeps: [o] });
  assert.throws(one(sweepOf("legs.0.delta", 30, 3, net * 1.1, [1, 1, 1, 1])), /BAD_RESULTS: .*it was run from another backtest/);
  assert.throws(one({ ...sweepOf("legs.0.delta", 30, 3, net, [1, 1, 1, 1]), totalCount: 9 }), /BAD_RESULTS: .*every cell/);
  // Near-copies of the author's run and settings outside the plan are no neighbours.
  assert.throws(one(sweepOf("legs.0.delta", 30, 0.01, net, [1, 1, 1, 1])), /BAD_RESULTS: .*run the sweep as planned/);
  assert.throws(one(sweepOf("entrySlippage", 30, 3, net, [1, 1, 1, 1])), /BAD_RESULTS: .*run the sweep as planned/);
  assert.throws(one({ ...sweepOf("legs.0.delta", 30, 3, net, [1, 1, 1, 1]), cells: [{}, {}, {}, {}, {}] }), /^Error: BAD_RESULTS/);
});

test("C11: fills outside the quotes and gains at bad quotes are a caution; too few quotes: not tested", () => {
  const f = folder(), a = answers(f).fillAudit, net = f.read("check-results.json").netPl.author;
  const at = (counts, sample = []) => judge(f, { fillAudit: { ...a, counts: { ...a.counts, ...counts }, sample } }).checks.C11;
  const trade = (pl, artifacts, outside = 0) => ({ dateOpened: "2024-01-08", timeOpened: "10:00:00", dateClosed: "2024-01-09", pl, artifacts, findings: Array.from({ length: outside }, () => ({ outsideQuotes: true })) });
  assert.equal(at({ artifacts: 1 }, [trade(-0.1 * net, [{}])]).outcome, "cap");
  assert.equal(at({ artifacts: 1 }, [trade(0.09 * net, [{}])]).outcome, "pass");
  // One trade with three fills outside is one trade.
  assert.equal(at({ outsideQuotes: 3 }, [trade(1, [], 3)]).metrics.outsideTrades, 1);
  assert.equal(at({ outsideQuotes: 6 }, Array.from({ length: 6 }, () => trade(1, [], 1))).outcome, "cap");
  assert.deepEqual([at({ quoted: 24 }).status, at({ quoted: 24 }).outcome, at({ quoted: 25 }).status], ["not_run", "pass", "run"]);
  // One trade decides nothing, neither way.
  assert.equal(at({ quoted: 1, outsideQuotes: 1 }, [trade(1, [], 1)]).status, "not_run");
  assert.equal(at({ sampled: 19, quoted: 19 }).status, "not_run");
  assert.equal(at({ quoted: 0 }).status, "not_run");
  assert.throws(() => at({ artifacts: 1 }), /BAD_RESULTS: fillAudit\.sample does not hold/);
});

test("C12: an interval that holds zero is a caution; a short window is not tested", () => {
  const f = folder(), a = answers(f).alpha;
  assert.equal(judge(f, { alpha: { ...a, alpha: { se: 0.0001 } } }).checks.C12.outcome, "cap");
  assert.equal(judge(f, { alpha: { ...a, alphaUsdPerDay: -10 } }).verdict, "unclear");
  const r = judge(f, { alpha: { ...a, window: { from: "2025-01-02", through: "2025-12-29" } } });
  assert.deepEqual([r.checks.C12.status, r.verdict], ["not_run", "continue"]);
  assert.match(r.notTested[0].reason, /for only 11 months of the record, 24 needed/);
});

test("answers of another run, capital, window or without a daily log are refused", () => {
  const f = folder(), { alpha, sharpe, fillAudit } = answers(f);
  for (const over of [{ alpha: { ...alpha, strategy: "x" } }, { alpha: { ...alpha, seriesSource: "trades" } }, { alpha: { ...alpha, capitalBasis: { mode: "fixed", amount: 1 } } }, { alpha: { ...alpha, benchmark: { ticker: "SPY" } } },
    { sharpe: { ...sharpe, baselineStrategy: null } }, { sharpe: { ...sharpe, window: { from: "2023-01-03", through: "2025-12-29" } } }, { sharpe: { ...sharpe, psr: undefined } }, { fillAudit: { ...fillAudit, strategy: "x" } }])
    assert.throws(() => judge(f, over), /^Error: BAD_RESULTS/, JSON.stringify(over));
});

test("nothing could be tested: the verdict of stage 1 stands and every gap is named", () => {
  const none = { notRun: "no such tool" }, r = judge(folder(), { fillAudit: none, alpha: none, sharpe: none, sweeps: [], sweepsNotRun: "no ok for the sweeps" });
  assert.deepEqual([r.verdict, r.notTested.map((n) => n.id)], ["continue", ["C11", "C12", "C13"]]);
  assert.match(r.notTested[2].reason, /no such tool; .*not varied: no ok for the sweeps/);
  const half = judge(folder(), { sweeps: [], sweepsNotRun: "no ok for the sweeps" }).checks.C13;
  assert.deepEqual([half.status, half.outcome, half.metrics.trials, half.reason], ["partial", "pass", 100, "delta of the short leg, profit target not varied: no ok for the sweeps"]);
});

test("risk and weekdays are shown and decide nothing", () => {
  const f = folder(), p = plan(f.dir), net = f.read("check-results.json").netPl.author;
  assert.deepEqual(p.weekdays.chosen, ["Monday"]);
  assert.deepEqual(f.read("all_days.settings.json"), { ...f.read("author.settings.json"), weeklyEntries: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] });
  const worst = { drawdowns: { ...answers(f).drawdowns, realistic: { filters: answers(f).drawdowns.realistic.filters, drawdownPeriod: { maxDrawdown: 99999 } } }, weekdays: [{ weekday: 1, trades: 1, netPl: net }, { weekday: 2, trades: 9, netPl: 10 * net }] };
  assert.deepEqual([judge(f).verdict, judge(f, worst).verdict, judge(f, { drawdowns: { notRun: "x" }, weekdays: { notRun: "x" } }).verdict], ["continue", "continue", "continue"]);
  judge(f);
  overview(["--run-folder", f.dir]);
  const [risk, days] = f.read("overview.json").checks.slice(-2);
  assert.deepEqual([risk.state, risk.result], ["info", "Largest drawdown $500, naive version $2,000"]);
  assert.match(days.result, /^Traded: Mon \$[\d,]+\. Left out: Tue no trades, Wed -\$300, Thu no trades, Fri no trades$/);
  // A display never stops the verdict.
  const own = answers(f).drawdowns.realistic, shown = (over) => { const r = judge(f, over); assert.equal(r.verdict, "continue"); return r.shown; };
  assert.equal(shown({ weekdays: [{ weekday: 1, trades: 1, netPl: net / 2 }] }).weekdays.status, "not_run");
  assert.equal(shown({ weekdays: {} }).weekdays.status, "not_run");
  assert.equal(shown({ drawdowns: { realistic: answers(f).drawdowns.naive } }).risk.status, "not_run");
  for (const drawdowns of [{ realistic: own }, { realistic: own, naive: { notRun: "x" } }]) assert.deepEqual(shown({ drawdowns }).risk.metrics, { drawdown: 500, naiveDrawdown: null });
  assert.equal(shown({ drawdowns: { realistic: { ...own, drawdownPeriod: null } } }).risk.metrics.drawdown, 0);
});

test("C13 without the luck part is not shown as passed; losing neighbours still reject", () => {
  const f = folder(), net = f.read("check-results.json").netPl.author, card = () => { overview(["--run-folder", f.dir]); return f.read("overview.json").checks.find((c) => c.id === "C13"); };
  assert.equal(judge(f, { sharpe: { notRun: "no such tool" } }).verdict, "continue");
  assert.deepEqual([card().state, card().result], ["none", "Not tested: luck: no such tool; 0 of 8 neighbours lose"]);
  judge(f, { sharpe: { notRun: "no such tool" }, sweeps: [sweepOf("legs.0.delta", 30, 3, net, [-1, -1, -1, -1]), sweepOf("exitConditions.0.maxProfit", 50, 5, net, [-1, 1, 1, 1])] });
  assert.equal(card().state, "reject");
});

test("a sweep that is missing is named, in every form", () => {
  const f = folder(), one = answers(f).sweeps.slice(0, 1);
  assert.match(judge(f, { sweeps: one }).checks.C13.reason, /^profit target not varied: not run$/);
  assert.match(judge(f, { sweeps: [...one, { notRun: "limit reached" }] }).checks.C13.reason, /^profit target not varied: limit reached$/);
  assert.match(judge(f, { sweeps: { notRun: "limit reached" } }).checks.C13.reason, /limit reached$/);
});

test("a strategy that is its own naive version: no baseline, no naive drawdown", () => {
  const f = folder(), rr = f.read("run-request.json"), a = answers(f);
  f.write("run-request.json", { ...rr, flags: { ...rr.flags, author_is_naive: true } });
  assert.equal(plan(f.dir).calls.get_sharpe_inference.baseline, undefined);
  assert.throws(() => judge(f), /the strategy is its own naive version: no baseline/);
  const r = judge(f, { sharpe: { ...a.sharpe, baselineStrategy: null } });
  assert.deepEqual([r.verdict, r.shown.risk.metrics.naiveDrawdown], ["continue", null]);
});

test("the plan leaves out sweeps that would build another strategy", () => {
  const paths = (p) => sweeps(p).sweeps.map((s) => s.dimension), child = settings({}, { maxProfit: null });
  child.legs[1].childMetricType = "Delta";
  assert.ok(!paths(child).some((d) => d.parameterPath === "legs.0.delta"));
  const none = { legs: [leg("s", "Sell", 7, { metricType: "StrikeOffset" }), leg("b", "Buy", 7)] };
  // No entry before the opening range ends, none for an entry window.
  const orb = { ...none, useOpeningRangeBreakout: true, openingRangeBreakoutEndTime: "10:30:00", entryTime: "10:50:00" };
  assert.deepEqual(paths(settings(orb, { maxProfit: null })).find((d) => d.parameterPath === "entryTime"), { parameterPath: "entryTime", start: 635, step: 15, end: 680 });
  assert.ok(!paths(settings({ ...none, useFloatingEntryTime: true, minEntryTime: "10:00:00", maxEntryTime: "11:00:00" }, { maxProfit: null })).length);
  assert.ok(!paths(settings({ ...none, entrySmaCondition: "CompareSma", entrySmaLength: 10, entrySmaLengthLesser: 9 }, { maxProfit: null })).some((d) => d.parameterPath === "entrySmaLength"));
  // A credit spread earns at most its credit; a debit strategy can earn more.
  assert.equal(paths(settings(none, { maxProfit: 95 }))[0].end, 100);
  assert.equal(paths(settings({ ...none, isEntryPremiumDebit: true }, { maxProfit: 95 }))[0].end, 105);
});

test("a strategy that trades every weekday needs no run for the weekdays", () => {
  const f = folder();
  f.write("author.settings.json", settings({ weeklyEntries: [] }));
  assert.equal(plan(f.dir).weekdays, null);
  assert.throws(() => f.read("all_days.settings.json"), /ENOENT/);
  assert.equal(judge(f).shown.weekdays, null);
});

test("an unclear stage 1 stays at most unclear", () => {
  const f = folder("A3", (cr) => { delete cr.checks.C6; });
  assert.deepEqual([judge(f).stage1, judge(f).verdict], ["unclear", "unclear"]);
});

test("the overview shows all checks and the verdict of both stages, and refuses a second stage of an older stage 1", () => {
  const f = folder();
  judge(f, { sharpe: { ...answers(f).sharpe, psr: 0.9 }, alpha: { notRun: "no such tool" } });
  const text = overview(["--run-folder", f.dir]), d = f.read("overview.json");
  assert.match(text, /\*\*Verdict: unclear\*\*, caution or not run: C13\. Both stages; stage 1 alone: continue\./);
  assert.match(text, /\*\*Not tested:\*\* .*C12 .*\(no such tool\)/);
  assert.deepEqual(d.checks.map((c) => c.id), [...Object.keys(thresholds.checks), ...Object.keys(thresholds.stage2.checks), "Info", "Info"]);
  assert.equal(d.verdict, "unclear");
  assert.match(d.checks.at(-3).result, /^Luck alone looks this good in over 99 % of cases \(100 tries assumed\); 0 of 8 neighbours lose$/);
  assert.doesNotMatch(text + JSON.stringify(d), /NaN|undefined/);
  f.write("check-results.json", { ...f.read("check-results.json"), runAt: "2027-01-01T00:00:00Z" });
  run(["--results", join(f.dir, "check-results.json")]);
  assert.throws(() => overview(["--run-folder", f.dir]), /NOT_READY: stage2\.json belongs to an earlier stage 1/);
  assert.throws(() => verdict(f.dir), /NOT_READY: stage 1 ran again after the plan/);
});

test("the command line: usage, and an error on stderr with exit 1", () => {
  const cli = (...a) => spawnSync(process.execPath, [join(skill, "scripts", "triage-stage2.mjs"), ...a], { encoding: "utf8" });
  assert.match(cli("plan").stderr, /^USAGE/);
  assert.equal(cli("grade", "--run-folder", ROOT).status, 1);
  assert.equal(JSON.parse(cli("plan", "--run-folder", folder().dir).stdout).schemaVersion, "lambo-stage2-request/1");
});
