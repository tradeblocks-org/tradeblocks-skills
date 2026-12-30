// The trade inference in the verdict (C10, C4 against zero, C5's number of days, the interval lines) and the overview.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { leftOut, main as overview } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-overview.mjs";
import { runRequest } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-run-request.mjs";
import { bestDays, run, summary, trendText } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";
import { BASE_COSTS, answer, c3Rule, c5, fixtures, scenariosIn, skill, thresholds, triageCase, withRows } from "./triage-helpers.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "inference-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

test("C5 leaves out 10 best days, fewer below 400 closing days, at least 3; the reject rule half of them", () => {
  assert.deepEqual([20, 100, 235, 380, 400, 2000].map((n) => { const { half, all } = bestDays(n); return [half, all]; }), [[1, 3], [1, 3], [3, 6], [5, 10], [5, 10], [5, 10]]);
});

// --- the verdict ------------------------------------------------------------------
const { passing, request, ev } = triageCase({ c3: () => ({ entries: withRows([{ dateOpened: "2020-01-06", expiry: "2020-01-13", expected: "2020-01-13", backExpiry: null }]), missingRuleDayShare: 0 }), rule: c3Rule(7, 1, "exact") });
const falls = (pValue, endOfLine) => ({ slopePerYear: -10, endOfLine, pValue });
const withTrend = (trend, over = {}) => passing({ tradeInference: { author: answer({ trend, ...over }) } });

test("C10 has four steps: no fall passes, an unlikely fall is one to watch, a likely one caps, a very likely one that used up the gain rejects", () => {
  assert.equal(ev().checks.C10.outcome, "pass");
  for (const [t, outcome, verdict] of [[falls(0.2, 20), "pass", "continue"], [falls(0.199, 20), "cap", "unclear"], [falls(0.001, 20), "cap", "unclear"], [falls(0.05, -5), "cap", "unclear"], [falls(0.049, 0), "reject", "reject"], [{ slopePerYear: 10, endOfLine: -5, pValue: 0.001 }, "pass", "continue"]]) {
    const r = ev(withTrend(t));
    assert.deepEqual([r.checks.C10.outcome, r.verdict], [outcome, verdict], JSON.stringify(t));
  }
  assert.match(summary(ev(withTrend(falls(0.4, 20))), thresholds), /^ {2}The gain per trade falls \(-10\.00 USD a year\); the line ends at 20\.00 USD; a decline is 80 % likely\.$/m);
  assert.match(trendText({ slopePerYear: -1, endOfLine: 1, p: 0.0001 }), /over 99 % likely/);
  assert.doesNotMatch(trendText({ slopePerYear: 1, endOfLine: 1, p: 0.0001 }), /likely/);
});

test("without the trade inference C5 and C10 are capped, never passed; a record too short for a trend is skipped, not capped", () => {
  const none = ev(passing({ tradeInference: {} }));
  for (const id of ["C5", "C10"]) assert.deepEqual([none.checks[id].status, none.checks[id].reason], ["not_run", "get_trade_inference of the author run not read (tradeInference.author)"]);
  assert.equal(none.verdict, "unclear");
  const short = ev(withTrend(null, { entryDays: 20, ci: { level: 0.95, low: null, high: null } }));
  assert.deepEqual([short.checks.C10.status, short.checks.C10.reason, short.verdict], ["skipped", "20 entry days, 32 needed for a trend", "continue"]);
  assert.ok(short.notTested.some((n) => n.id === "C10"));
});

test("a TradeBlocks version without get_trade_inference: every other check decides as before, C10 is listed as not tested", () => {
  const without = (over = {}) => passing({ tradeInference: { notOffered: true }, ...over });
  const r = ev(without());
  assert.equal(r.verdict, "continue");
  assert.deepEqual([r.checks.C10.status, r.checks.C10.outcome], ["skipped", "pass"]);
  assert.ok(r.notTested.some((n) => n.id === "C10" && /no get_trade_inference/.test(n.reason)));
  assert.deepEqual(r.checks.C5.metrics, ev().checks.C5.metrics);
  assert.match(summary(r, thresholds), /Best days left out: 5 \(plWithoutBestHalf\) and 10 \(bestDaysShare\)\./);
  assert.throws(() => ev(passing({ tradeInference: { notOffered: true, author: answer() } })), /^Error: BAD_RESULTS: tradeInference holds answers and notOffered/);
  // Its own naive version: a loss still rejects; a gain without an interval caps.
  const alone = (author) => { const p = without({ runs: { author: "a", cost_2x: "c" }, netPl: { author, cost_2x: 4800 } }); p.runSizes.a = { n: 1, contracts: 1, entries: 150 }; delete p.checks.C4; return ev(p, request({}, { author_is_naive: true })); };
  assert.deepEqual([alone(6000).checks.C4.metrics.point, alone(6000).checks.C4.outcome], [40, "cap"]);
  assert.equal(alone(-6000).gateFailed, true);
});

test("C10 is not run off the base costs and not counted after a failed gate", () => {
  const t = falls(0.001, -5);
  assert.equal(ev(withTrend(t), request({}, { author_costs_match_base: false })).checks.C10.status, "not_run");
  const p = withTrend(t);
  p.checks.C4 = { metrics: { point: -1, ciLow: -2, ciHigh: 1 } };
  assert.equal(ev(p).checks.C10.afterGate, true);
});

test("the trade inference is the tool's answer for the whole run: another net P&L or a changed form is refused", () => {
  assert.throws(() => ev(passing({ tradeInference: { author: answer({ netPl: 5000 }) } })), /^Error: BAD_RESULTS: tradeInference\.author has a net P&L of 5000, get_statistics 6000/);
  for (const bad of [{ trend: undefined }, { ci: undefined }, { meanPerEntry: "40" }, { closingDays: undefined }])
    assert.throws(() => ev(passing({ tradeInference: { author: answer(bad) } })), /^Error: BAD_RESULTS: tradeInference\.author is the get_trade_inference answer unchanged/);
});

test("C5 reads the rows of the numbers of days that the record's length gives, and refuses rows without them", () => {
  const p = (closingDays) => { const x = withTrend(answer().trend, { closingDays }); x.checks.C5.plWithoutBestDays = c5(0, 0).plWithoutBestDays.map((r) => ({ n: r.n, pl: 1000 * r.n, shareOfTotal: r.n / 100 })); return x; };
  assert.deepEqual(ev(p(500)).checks.C5.metrics, { plWithoutBestHalf: 5000, bestDaysShare: 0.1, positiveYearShare: 1 });
  const few = ev(p(100));
  assert.deepEqual(few.checks.C5.metrics, { plWithoutBestHalf: 1000, bestDaysShare: 0.03, positiveYearShare: 1 });
  assert.match(summary(few, thresholds), /Best days left out: 1 \(plWithoutBestHalf\) and 3 \(bestDaysShare\) of 100 closing days\./);
  const cut = p(500);
  cut.checks.C5.plWithoutBestDays.pop();
  assert.throws(() => ev(cut), /^Error: BAD_RESULTS: C5 plWithoutBestDays are the get_statistics rows unchanged.*n 5 and 10/);
});

const per = (mean, low, high, netPl) => answer({ meanPerEntry: mean, netPl, ci: { level: 0.95, low, high } });
test("the gain per trade with its interval stands beside C4, C7 and C8 and changes no outcome", () => {
  const r = ev(passing({ tradeInference: { author: per(40, 10, 70, 6000), naive: per(5, -20, 30, 750), cost_2x: per(32, -1, 61, 4800), latestStart: per(20, null, null, 400) } }));
  assert.deepEqual(Object.values(r.checks).map((c) => c.outcome), Object.values(ev().checks).map((c) => c.outcome));
  const text = summary(r, thresholds);
  assert.match(text, /realistic run 40\.00 USD \[10\.00, 70\.00\]; naive 5\.00 USD \[-20\.00, 30\.00\]\./);
  assert.match(text, /cost_2x 32\.00 USD \[-1\.00, 61\.00\]\./);
  assert.match(text, /from 2021-07-01 20\.00 USD \[too few trades\]\./);
});

test("a strategy that is its own naive version: no naive run, C4 against zero", () => {
  const alone = request({}, { author_is_naive: true });
  const at = (author) => { const p = passing({ runs: { author: "a", cost_2x: "c" }, tradeInference: author ? { author } : {} }); delete p.checks.C4; return ev(p, alone); };
  const good = at(per(40, 10, 70, 6000));
  assert.deepEqual([good.checks.C4.outcome, good.verdict], ["pass", "continue"]);
  assert.match(summary(good, thresholds), /^C4 Gain after costs is above zero .*: PASS — point 40\.00 USD\/trade/m);
  assert.equal(at(per(10, -5, 25, 6000)).checks.C4.outcome, "cap");
  assert.equal(at(per(10, null, null, 6000)).checks.C4.outcome, "cap");
  const lost = at(per(-10, -25, 5, 6000));
  assert.deepEqual([lost.gateFailed, lost.verdict, lost.checks.C4.hint], [true, "reject", undefined]);
  assert.equal(at(null).checks.C4.reason, "get_trade_inference of the author run not read (tradeInference.author)");
});

test("C3 says how many rule days could not be traded, or that the TradeBlocks version does not tell", () => {
  const at = (impossibleRuleDays) => { const p = passing(); p.checks.C3.impossibleRuleDays = impossibleRuleDays; return summary(ev(p), thresholds); };
  assert.match(at(31), /^ {2}Not counted as missing: 31 rule days on which no trade could be opened/m);
  assert.doesNotMatch(at(0), /no trade could be opened/);
  assert.match(at(null), /^ {2}This TradeBlocks version does not leave out days on which no trade could be opened/m);
  assert.throws(() => at("31"), /^Error: BAD_RESULTS: C3 impossibleRuleDays is/);
});

// --- the run request ----------------------------------------------------------------
const leg = (id, buySell, strikeOffset) => ({ id, type: "Put", buySell, quantity: 1, daysToExpiration: 7, metricType: "StrikeOffset", strikeOffset });
const settings = (over = {}, exit = {}) => ({ underlying: "SPX", rangeStart: "2020-01-01", rangeEnd: "2023-12-31", startingFunds: 100000, entryTime: "10:00:00", weeklyEntries: ["Monday"], useExactDte: true,
  allocationPercentage: 0, maxContractsPerTrade: 1, ignoreMarginRequirements: true, blackoutDays: null, legs: [leg("s", "Sell", -50), leg("b", "Buy", -100)],
  exitConditions: [{ id: "e", name: "All legs", legIds: ["s", "b"], maxProfit: null, maxLoss: null, ...exit }], ...over });

test("run request: the naive version is recognised by its settings; any lever, exit on the expiry day included, brings the naive run back", () => {
  const sc = scenariosIn(ROOT), roles = (p) => { const r = runRequest(p, sc, "X"); return [r.flags.author_is_naive, r.runs.some((x) => x.role === "naive")]; };
  assert.deepEqual(roles(settings()), [true, false]);
  assert.deepEqual(roles(settings({ entryMinVix: null, reentryConditions: [], capProfits: false }, { useProfitActions: false })), [true, false]);
  for (const p of [settings({ entryMinVix: 15 }), settings({ blackoutDays: "2020-03-02" }), settings({ allocationPercentage: 5 }), settings({}, { maxLoss: 200 }), settings({}, { exitTime: "15:00:00" }), settings({}, { exitAtDte: 0 })])
    assert.deepEqual(roles(p), [false, true]);
});

test("the overview names what the naive version leaves out", () => {
  const p = settings({ entryMinVix: 15, blackoutDays: "2020-03-02" }, { maxLoss: 200, maxProfit: 50, exitTime: "15:00:00" });
  assert.equal(leftOut(p, settings()), "entry filters, skipped days, profit target, stop, exit time");
});

// --- the overview on files ---------------------------------------------------------------
/** The run folder of A3 with settings, yearly P&L and key figures; `change` edits the check results. */
function folder({ names = {}, change = () => {}, ref } = {}) {
  const dir = mkdtempSync(join(ROOT, "a3-"));
  cpSync(join(fixtures, "A3"), dir, { recursive: true });
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8")), write = (f, x) => writeFileSync(join(dir, f), JSON.stringify(x));
  const cr = read("check-results.json"), sheet = read("rule-sheet.json");
  cr.yearlyNetPl = { author: [{ year: 2022, netPl: 4000 }, { year: 2024, netPl: -500 }], naive: [{ year: 2022, netPl: -5210 }] };
  cr.keyFigures = { winRate: 0.72, avgWin: 100, avgLoss: -200, maxDrawdown: 3.456 };
  change(cr);
  write("check-results.json", cr);
  if (ref) write("rule-sheet.json", { ...sheet, source: { ...sheet.source, ref } });
  write("names.json", { author: "x", ...names });
  write("author.settings.json", settings(BASE_COSTS, { maxProfit: 50 }));
  write("naive.settings.json", settings(BASE_COSTS));
  const report = run(["--results", join(dir, "check-results.json"), "--summary", join(dir, "summary.md")]).report;
  return { dir, report, text: () => overview(["--run-folder", dir]), data: () => read("overview.json") };
}

test("the overview: strategy, verdict, key figures, since publication; the pictures' data; a rerun is byte-identical", () => {
  const { dir, report, text, data } = folder({ names: { published: "2024-01-01", naiveOf: "first <b>" }, ref: 'Tom\'s <script>alert("1")</script>\n& co',
    change: (cr) => { cr.sincePublication = { since: answer({ entries: 40, meanPerEntry: -3, ci: { low: null, high: null } }), before: answer() }; } });
  const first = text();
  assert.ok(first.includes(`**Verdict: ${report.verdict}**`));
  assert.ok(first.startsWith("**Tom's \\<script\\>"));
  assert.match(first, /- \*\*Naive version:\*\* same entry without profit target; held to expiry/);
  assert.match(first, /72 % winners; the average winner is 0\.50 times the average loser; largest drawdown 3\.5 % of the account/);
  assert.match(first, /\*\*Since publication \(2024-01-01\):\*\* -\$3 per trade \[too few trades\] from 40 trades; before: \$40 per trade \[\$10, \$70\] from 150 trades\./);
  assert.match(first, /picked after it did better in another triage \(first \\<b\\>\)/);
  assert.match(first, /Not advice/);
  const d = data();
  assert.deepEqual(d.checks.map((c) => c.id), Object.keys(thresholds.checks));
  assert.deepEqual(d.netPlPerYear, { years: [2022, 2023, 2024], series: [{ name: "Strategy", netPl: [4000, 0, -500] }, { name: "Naive version", netPl: [-5210, 0, 0] }] });
  assert.equal(d.notAdvice, "Not advice.");
  const bytes = () => ["overview.md", "overview.json"].map((f) => readFileSync(join(dir, f), "utf8")), before = bytes();
  assert.doesNotMatch(before.join(), /NaN|undefined|Infinity/);
  text();
  assert.deepEqual(bytes(), before);
});

test("the cards: a fall to watch, no stop, a check that was not run; figures that were not read are left out", () => {
  const f = folder({ change: (cr) => { delete cr.checks.C6; delete cr.yearlyNetPl; delete cr.keyFigures; cr.tradeInference.author.trend = falls(0.5, 20); } });
  assert.doesNotMatch(f.text(), /Key figures|undefined/);
  const d = f.data(), by = Object.fromEntries(d.checks.map((c) => [c.id, c]));
  assert.deepEqual([by.C10.state, by.C10.label], ["watch", "watch"]);
  assert.match(by.C6.result, /^Not tested: /);
  assert.deepEqual([by.C9.state, by.C9.result], ["na", "The strategy has no stop"]);
  assert.equal(d.netPlPerYear, null);
});

test("the overview needs the verdict first", () => {
  assert.throws(() => overview(["--run-folder", mkdtempSync(join(ROOT, "empty-"))]), /^Error: NOT_READY: handover\.json/);
});

test("render_overview.py draws both pictures where matplotlib is installed, and says so where it is not", (t) => {
  const script = join(skill, "scripts", "render_overview.py"), f = folder({ ref: "Costs $1 and $2 a very long name of a strategy that would leave the picture otherwise" });
  f.text();
  const py = process.env.PYTHON ?? "python3";
  if (spawnSync(py, ["--version"]).error) return t.skip("no Python");
  const out = spawnSync(py, [script, join(f.dir, "overview.json"), f.dir], { encoding: "utf8" });
  if (spawnSync(py, ["-c", "import matplotlib"]).status !== 0) return assert.match(out.stderr, /^matplotlib is not installed/);
  assert.equal(out.status, 0, out.stderr);
  for (const n of ["overview-checks.png", "overview-years.png"]) assert.equal(readFileSync(join(f.dir, n)).subarray(1, 4).toString(), "PNG", n);
});
