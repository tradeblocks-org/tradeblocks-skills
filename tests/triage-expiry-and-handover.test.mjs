// C3 on sparse expiries, the exit-mix guard, handover.json, the end line, vendor numbers.
// Synthetic fixtures only; A5's per-entry C3 rows are the ones in its check-results.json (re-read from its TradeBlocks block).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, existsSync, rmSync, cpSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DuckDBInstance } from "@duckdb/node-api";

import { evaluate, run, summary } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";
import { runRequest } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-run-request.mjs";
import { thresholds, fixtures, skill, withRows, c3Rule, triageCase, scenariosIn } from "./triage-helpers.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "triage-v12-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const expected = JSON.parse(readFileSync(join(fixtures, "expected.json"), "utf8"));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// --- dates ----------------------------------------------------------------------
const DAY = 864e5;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const plus = (d, n) => iso(Date.parse(d) + n * DAY);
const dte = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
/** Every date from..through on weekday wd (0 = Sunday). */
function weekdays(from, through, wd) {
  const out = [];
  for (let t = Date.parse(from); t <= Date.parse(through); t += DAY) if (new Date(t).getUTCDay() === wd) out.push(iso(t));
  return out;
}
const thirdFriday = (y, m) => iso(Date.UTC(y, m, 1 + ((5 - new Date(Date.UTC(y, m, 1)).getUTCDay() + 7) % 7) + 14));
const monthlies = (y0, y1) => Array.from({ length: (y1 - y0 + 1) * 12 }, (_, i) => thirdFriday(y0 + Math.floor(i / 12), i % 12));
/** The first listed expiry at or above open + days. */
const firstAtLeast = (listed, open, days) => listed.find((x) => x >= plus(open, days));

// SPY call calendar 60/90, Friday entries, a Friday-only listing in the seen set:
// the front leg takes the first Friday at or above 60 DTE (63), the back leg the first at or above 90 (91).
const FRIDAYS = weekdays("2020-01-03", "2023-12-29", 5);
const B1_ROWS = withRows(FRIDAYS.map((d) => ({ dateOpened: d, expiry: plus(d, 63), expected: plus(d, 63), backExpiry: plus(d, 91) })));

// A passing check-results object (as in triage-verdict.test.mjs) with C3 in the raw form: the c3Sql rows
// unchanged (one per author entry) plus the missing rule days.
const { passing, request, split, ev } = triageCase({ name: "synthetic-v12", runAt: "2026-11-28T00:00:00Z",
  c3: () => ({ entries: B1_ROWS, missingRuleDayShare: 0, missingRuleDaysRun: "author" }), rule: { c3MissingDaysRun: "author", ...c3Rule(60, 5) } });
const withC3 = (C3) => passing({ checks: { ...passing().checks, C3: { ...C3, entries: withRows(C3.entries) } } });

// ---------------------------------------------------------------------------

test("SPY 60/90 Friday, firstAtLeast, Friday-only listing in the seen set -> mismatch 0 %, effective front-leg DTE 63 named, back leg information only, source runs", () => {
  const r = ev();
  const c3 = r.checks.C3;
  assert.equal(c3.status, "run");
  assert.equal(c3.outcome, "pass");
  assert.equal(c3.metrics.maxYearDteMismatchShare, 0, "63 DTE is the nearest listed expiry, not a mismatch");
  assert.equal(c3.metrics.sparseTradeShare, 0);
  assert.equal(r.verdict, "continue");
  assert.deepEqual(c3.years.map((y) => Number(y.year)), [2020, 2021, 2022, 2023]);
  for (const y of c3.years) {
    assert.equal(y.flagged, false, y.year);
    assert.equal(y.effectiveDte, 63, y.year);
    assert.equal(y.source, "runs", y.year);
  }
  const line = summary(r, thresholds).split("\n").find((l) => l.startsWith("C3 "));
  assert.match(line, /\b63\b/, "effective front-leg DTE named");
  assert.match(line, /expir\w* seen in the runs/i, "listing source named");
  assert.match(line, /back leg[^\n]*\b91\b/i, "back leg named as information");
  // The back leg is information only: a back leg off any listing changes nothing (C3 stays on the front leg).
  const odd = withC3({ ...passing().checks.C3, entries: B1_ROWS.map((x) => ({ ...x, backExpiry: plus(x.dateOpened, 120) })) });
  assert.equal(ev(odd).checks.C3.metrics.maxYearDteMismatchShare, 0);
  // A traded expiry that is not the expected one is still a mismatch.
  const late = withC3({ ...passing().checks.C3, entries: B1_ROWS.map((x, i) => (i % 10 === 0 ? { ...x, expiry: plus(x.dateOpened, 70) } : x)) });
  const lr = ev(late);
  assert.ok(lr.checks.C3.metrics.maxYearDteMismatchShare > 0.05);
  assert.equal(lr.stoppedAt, "C3");
  // Exact: the expected expiry is the target itself, so 63 against a stated 60 is a mismatch.
  assert.equal(ev(passing(), request({ ...c3Rule(60, 5, "exact") })).checks.C3.metrics.maxYearDteMismatchShare, 1);
});

test("c3Sql takes the expiries seen across all runs of the block; front leg = earliest leg expiry; year from the open date; exact = open + dte", async () => {
  // A SPY strategy needs a SPY base scenario (no SPX costs on SPY).
  const sc = scenariosIn(ROOT, { scenarios: { base: { entrySlippage: 0.3, exitSlippage: 0.1, stopLossSlippage: 0.6, openingFees: 2, closingFees: 2, underlying: "SPY" } }, underlying: "SPY" });
  const p = (over) => ({ parameters: { underlying: "SPY", rangeStart: "2020-01-03", rangeEnd: "2021-12-31", startingFunds: 100000, entryTime: "10:00:00", weeklyEntries: ["Friday"],
    legs: [{ type: "Call", buySell: "Sell", daysToExpiration: 60, metricType: "Delta", delta: 50 }, { type: "Call", buySell: "Buy", daysToExpiration: 90, metricType: "Delta", delta: 50 }],
    exitConditions: [{ maxProfit: 30, profitType: "Percentage" }], entrySlippage: 0.3, exitSlippage: 0.1, stopLossSlippage: 0.6, openingFees: 2, closingFees: 2, maxContractsPerTrade: 1, ...over } });
  const out = runRequest(p(), sc, "X");
  assert.equal(typeof out.c3Sql, "string", "run-request.json carries the finished C3 query (like c8Sql)");
  assert.match(out.c3Sql, /<block_id>/);
  // OO leg text: quantity, month, day (no year), strike, type, side, price.
  const leg = (d) => `${new Date(d).toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${Number(d.slice(8))}`;
  const legs = (front, back, backFirst = false) => (backFirst ? [`1 ${leg(back)} 300 C BTO 2.00`, `1 ${leg(front)} 300 C STO 1.00`] : [`1 ${leg(front)} 300 C STO 1.00`, `1 ${leg(back)} 300 C BTO 2.00`]).join(" | ");
  const db = await (await DuckDBInstance.create(":memory:")).connect();
  await db.run("CREATE SCHEMA trades; CREATE TABLE trades.trade_data(block_id VARCHAR, strategy VARCHAR, date_opened DATE, legs VARCHAR)");
  const rows = [
    // Author: the first Friday at or above 60 (63) and 90 (91), one entry with the back leg listed first, one crossing the year.
    ["X", "2020-01-03", legs("2020-03-06", "2020-04-03")],
    ["X", "2020-01-10", legs("2020-03-13", "2020-04-10", true)],
    ["X", "2020-11-06", legs("2021-01-08", "2021-02-05")],
    // Author took 70 DTE while 63 DTE was listed: only the naive run traded that expiry.
    ["X", "2020-02-07", legs("2020-04-17", "2020-05-08")],
    ["X naive", "2020-02-07", legs("2020-04-10", "2020-05-08")],
    // Another block: never part of the seen set.
    ["X", "2020-02-07", legs("2020-04-09", "2020-05-08"), "other"],
  ];
  for (const [strategy, d, l, block = "b"] of rows) await db.run(`INSERT INTO trades.trade_data VALUES ('${block}', '${strategy}', DATE '${d}', '${l}')`);
  const q = async (sql) => (await db.runAndReadAll(sql.replaceAll("<block_id>", "b"))).getRowObjectsJson();
  const got = await q(out.c3Sql);
  assert.deepEqual(got.map((x) => [x.dateOpened, x.expiry, x.expected, x.backExpiry]), [
    ["2020-01-03", "2020-03-06", "2020-03-06", "2020-04-03"],
    ["2020-01-10", "2020-03-13", "2020-03-13", "2020-04-10"],
    ["2020-02-07", "2020-04-17", "2020-04-10", "2020-05-08"],
    ["2020-11-06", "2021-01-08", "2021-01-08", "2021-02-05"],
  ]);
  // Each row carries the result's row count, so rows cut by run_sql's limit are seen.
  assert.deepEqual(got.map((x) => x.rows), [4, 4, 4, 4], "an integer, not a BIGINT string");
  // Exact: the expected expiry is open + dte, whatever is listed.
  const exact = await q(runRequest(p({ useExactDte: true }), sc, "X").c3Sql);
  assert.equal(exact[0].expected, "2020-03-03");
});

// ---------------------------------------------------------------------------

// 45 DTE Mondays; 2013-2015 list monthlies only (third Friday), later years Friday weeklies.
function b2Rows(lastYear, mismatch = () => false) {
  const listed = [...monthlies(2013, 2015), ...weekdays("2016-02-19", `${lastYear + 1}-03-31`, 5), ...monthlies(2016, lastYear + 1)].sort();
  return weekdays("2013-01-07", `${lastYear}-12-31`, 1).map((d, i) => {
    const exp = firstAtLeast([...new Set(listed)], d, 45);
    return { dateOpened: d, expiry: mismatch(d, i) ? plus(exp, 7) : exp, expected: exp };
  });
}
const b2 = (rows, lastYear) => ev(withC3({ entries: rows, missingRuleDayShare: 0, missingRuleDaysRun: "author" }), request({ range: { from: "2013-01-01", through: `${lastYear}-12-31` }, ...c3Rule(45, 1, "firstAtLeast", { from: "2013-01-01", through: `${lastYear}-12-31` }) }));

test("sparse years (45 DTE Mondays, monthlies only 2013-2015) are flagged, listed with their effective DTE and left out of the mismatch share; no cap while they hold <= 50 % of trades", () => {
  // Self-check of the fixture: the monthly years miss 45 DTE by more than max(25 % of 45, 5) = 11.25 days on average, the weekly years do not.
  const rows = b2Rows(2020);
  const meanDev = (y) => { const r = rows.filter((x) => x.dateOpened.startsWith(y)); return r.reduce((s, x) => s + Math.abs(dte(x.dateOpened, x.expected) - 45), 0) / r.length; };
  for (const y of ["2013", "2014", "2015"]) assert.ok(meanDev(y) > 11.25, `${y} ${meanDev(y)}`);
  for (const y of ["2016", "2017", "2020"]) assert.ok(meanDev(y) <= 11.25, `${y} ${meanDev(y)}`);
  // Mismatches inside a flagged year are left out of the share.
  const r = b2(b2Rows(2020, (d, i) => d.startsWith("2014") && i % 3 === 0), 2020);
  const c3 = r.checks.C3;
  assert.deepEqual(c3.years.filter((y) => y.flagged).map((y) => Number(y.year)), [2013, 2014, 2015]);
  for (const y of c3.years.filter((y) => y.flagged)) {
    assert.equal(typeof y.effectiveDte, "number");
    assert.ok(y.effectiveDte > 45 + 11.25, `${y.year} ${y.effectiveDte}`);
  }
  assert.equal(c3.metrics.maxYearDteMismatchShare, 0, "the flagged year's mismatches do not count");
  const flaggedShare = rows.filter((x) => x.dateOpened < "2016").length / rows.length;
  assert.ok(flaggedShare < 0.5);
  assert.equal(c3.metrics.sparseTradeShare, flaggedShare);
  assert.equal(c3.outcome, "pass");
  assert.equal(r.stoppedAt, null);
  const line = summary(r, thresholds).split("\n").find((l) => /not attainable/.test(l));
  assert.ok(line, "the summary names the flagged years");
  for (const y of c3.years.filter((y) => y.flagged)) assert.ok(line.includes(String(y.year)) && line.includes(String(y.effectiveDte)), line);
  // Mismatches in an unflagged year still count (and stop at C3).
  const late = b2(b2Rows(2020, (d, i) => d.startsWith("2017") && i % 5 === 0), 2020);
  assert.ok(late.checks.C3.metrics.maxYearDteMismatchShare > 0.05);
  assert.equal(late.stoppedAt, "C3");
});

test("flagged years holding more than 50 % of the trades cap C3 (stop, unclear)", () => {
  const r = b2(b2Rows(2017), 2017);
  assert.ok(r.checks.C3.metrics.sparseTradeShare > 0.5);
  assert.equal(r.checks.C3.outcome, "cap");
  assert.deepEqual(r.checks.C3.triggered.map((t) => t.metric), ["sparseTradeShare"]);
  assert.equal(r.stoppedAt, "C3");
  assert.equal(r.verdict, "unclear");
});

test("thresholds: the sparse rule lives under checks.C3 with its tolerance (25 %, at least 5 days) and a cap above 50 %, with date and reason", () => {
  const c3 = thresholds.checks.C3;
  assert.equal(c3.sparseTolerancePct, 0.25);
  assert.equal(c3.sparseToleranceMinDays, 5);
  assert.deepEqual(c3.rules.find((x) => x.metric === "sparseTradeShare"), { metric: "sparseTradeShare", op: ">", value: 0.5, outcome: "cap", unit: "share" });
  assert.equal(c3.changed, "2026-11-28");
  assert.match(c3.reason, /not attainable|sparse/i);
});

// ---------------------------------------------------------------------------

const A5_C3 = JSON.parse(readFileSync(join(fixtures, "A5", "check-results.json"), "utf8")).checks.C3;

test("A5 with its per-entry rows (runs-seen listing) is still unclear at C3: every year misses 7 DTE by more than 5 days", () => {
  const dir = mkdtempSync(join(ROOT, "a5-"));
  cpSync(join(fixtures, "A5"), dir, { recursive: true });
  const cr = JSON.parse(readFileSync(join(dir, "check-results.json"), "utf8"));
  cr.checks.C3 = { entries: A5_C3.entries, missingRuleDayShare: cr.checks.C3.missingRuleDayShare, missingRuleDaysRun: "naive" };
  writeFileSync(join(dir, "check-results.json"), JSON.stringify(cr));
  const rq = JSON.parse(readFileSync(join(dir, "run-request.json"), "utf8"));
  writeFileSync(join(dir, "run-request.json"), JSON.stringify({ ...rq, ...c3Rule(7, 1, "firstAtLeast", rq.range) }));
  const { report } = run(["--results", join(dir, "check-results.json")]);
  assert.equal(A5_C3.entries.length, 109);
  assert.equal(report.verdict, "unclear");
  assert.equal(report.stoppedAt, "C3");
  assert.equal(report.checks.C3.metrics.sparseTradeShare, 1);
  assert.deepEqual(report.checks.C3.years.map((y) => [Number(y.year), y.flagged, y.source]), [[2016, true, "runs"], [2017, true, "runs"], [2018, true, "runs"]]);
  assert.deepEqual({ C1: report.checks.C1.outcome, C2: report.checks.C2.outcome, C3: report.checks.C3.outcome }, expected.A5.checks);
});

// ---------------------------------------------------------------------------

// The real case of 2026-11-28: a Percentage profit target, its share 0.819 on the author run, 0.694 on author_base.
const REAL_MIX = { author: { "Profit Target": 570, Expired: 44, "Would've Exercised": 82 }, authorBase: { "Profit Target": 481, Expired: 68, "Would've Exercised": 144 } };
const based = (mix = REAL_MIX, overrides = {}) => passing({ runs: { author: "a", author_base: "ab", naive: "n", cost_2x: "c" }, exitMix: mix, ...overrides });
const offBase = (closingOrder) => request({}, { author_costs_match_base: false, author_closing_order_profit_exit: closingOrder });

test("exit-mix shift 12.5 % without a ClosingOrder profit exit -> C4-C9 run on the realistic run, the shift is reported per class", () => {
  const r = ev(based(), offBase(false));
  assert.notEqual(r.exitMix.status, "changed");
  for (const id of ["C4", "C5", "C6", "C7", "C8"]) assert.notEqual(r.checks[id].status, "not_run", id);
  assert.equal(r.costBasis.checkedRun, "ab");
  assert.equal(r.verdict, "continue");
  assert.equal(r.exitMix.author.other, 82, "Would've Exercised stays other");
  const line = summary(r, thresholds).split("\n").find((l) => l.startsWith("Exit mix:"));
  assert.ok(line, "the shift is a finding in the summary");
  assert.match(line, /12\.5 %/);
  assert.match(line, /profit.target/i);
  assert.doesNotMatch(line, /C4-C9 not run/);
  assert.ok(!r.notTested.some((n) => n.id === "exitMix"));
  // Missing counts cap; the author without intra-minute compares profit target and time only.
  assert.equal(ev(based(null), offBase(false)).exitMix.status, "not_run");
  assert.equal(ev(based(null), offBase(false)).verdict, "unclear");
});

test("a ClosingOrder profit exit whose share drops by more than 0.10 -> C4-C9 not run, verdict at most unclear; a rise or a drop at 0.10 does not stop", () => {
  const withReject = (mix) => based(mix, { checks: { ...passing().checks, C5: { plWithoutBest5: -1, best10ShareOfTotal: 0.2, positiveYearShare: 1 } } });
  const r = ev(withReject(), offBase(true));
  assert.equal(r.exitMix.status, "changed");
  for (const id of ["C4", "C5", "C6", "C7", "C8"]) assert.equal(r.checks[id].status, "not_run", id);
  assert.equal(r.verdict, "unclear", "never reject on a run that is a different strategy");
  assert.match(summary(r, thresholds), /^Exit mix: [^\n]*C4-C9 not run/m);
  // Drop only (author share - realistic share): the realistic run hitting the target more often does not stop.
  const rise = { author: REAL_MIX.authorBase, authorBase: REAL_MIX.author };
  assert.notEqual(ev(based(rise), offBase(true)).exitMix.status, "changed");
  // The whole profit-target class is tested: other classes moving does not stop, even with a ClosingOrder exit.
  const expiry = { author: { "Profit Target": 50, Expired: 50, "Stop Loss": 0 }, authorBase: { "Profit Target": 50, Expired: 20, "Stop Loss": 30 } };
  assert.notEqual(ev(based(expiry), offBase(true)).exitMix.status, "changed");
  // 0.10 exactly is not more than the guard value.
  const edge = { author: { "Profit Target": 60, Expired: 40 }, authorBase: { "Profit Target": 50, Expired: 50 } };
  assert.notEqual(ev(based(edge), offBase(true)).exitMix.status, "changed");
});

test("exit-mix inputs: the run request names a ClosingOrder profit exit; without that flag an exit mix is not compared on a guess (BAD_RUN_REQUEST); thresholds name the scope", () => {
  assert.equal(thresholds.exitMix.value, 0.1);
  assert.equal(thresholds.exitMix.scope, "closingOrderProfitExit");
  const rr = request({}, { author_costs_match_base: false });
  delete rr.flags.author_closing_order_profit_exit;
  assert.throws(() => ev(based(), rr), /^Error: BAD_RUN_REQUEST: .*triage-run-request\.mjs/);
  const sc = scenariosIn(ROOT, { underlying: "SPX" });
  const flag = (groups) => runRequest({ parameters: { underlying: "SPX", rangeStart: "2022-01-03", rangeEnd: "2025-12-31", startingFunds: 100000, entryTime: "10:00:00",
    legs: [{ type: "Put", buySell: "Sell", daysToExpiration: 7, metricType: "Delta", delta: 20 }, { type: "Put", buySell: "Buy", daysToExpiration: 7, metricType: "Delta", delta: 10 }],
    exitConditions: groups, entrySlippage: 0.1, exitSlippage: 0.1, stopLossSlippage: 0.1, openingFees: 1, closingFees: 1, maxContractsPerTrade: 1 } }, sc, "X").flags.author_closing_order_profit_exit;
  assert.equal(flag([{ maxProfit: 30, profitType: "Percentage" }]), false);
  assert.equal(flag([{ maxProfit: 30, profitType: "Percentage" }, { maxProfit: 0.05, profitType: "ClosingOrder" }]), true);
  assert.equal(flag([]), false);
});

// --- handover.json ---------------------------------------------------------------

const TOP = ["schemaVersion", "skill", "source", "ruleSheet", "block", "runs", "costs", "checks", "verdict", "deviations", "vendorNumbers", "returnBasis", "notTested", "files", "createdAt"];
const OUTCOMES = ["pass", "cap", "reject", "not run", "n/a"];
/** Lambo-handover/1 by hand (no JSON-schema library in this repo). */
function validHandover(h, report, folder) {
  assert.deepEqual(Object.keys(h).sort(), [...TOP].sort());
  assert.equal(h.schemaVersion, "lambo-handover/1");
  assert.equal(h.skill.name, "is-this-backtest-lambo-or-lada");
  assert.equal(h.skill.version, report.versions.skill);
  assert.equal(h.skill.thresholdsSha256, report.thresholdsSha256);
  assert.equal(h.block, report.blockId);
  assert.deepEqual(h.source, report.source);
  assert.deepEqual(h.ruleSheet, report.ruleSheet);
  const roles = Object.keys(report.runs);
  assert.deepEqual(Object.keys(h.runs).sort(), roles.sort());
  for (const role of roles) {
    const x = h.runs[role];
    for (const k of ["label", "captureId", "settingsFile", "savedBacktestId", "runId", "rangeStart", "rangeEnd"]) assert.ok(k in x, `${role}.${k}`);
    assert.equal(x.label, report.runs[role]);
    assert.equal(x.captureId, report.captureIds[role]);
    assert.equal(x.settingsFile, `${role}.settings.json`);
  }
  assert.deepEqual(roles.filter((role) => h.runs[role].realistic === true), [Object.keys(report.runs).find((role) => report.runs[role] === report.costBasis.checkedRun)]);
  assert.deepEqual(Object.keys(h.checks), ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9"]);
  for (const [id, c] of Object.entries(h.checks)) {
    assert.ok(OUTCOMES.includes(c.outcome), `${id}: ${c.outcome}`);
    assert.ok("metrics" in c && "threshold" in c, id);
    // Logged, not counted after the failed gate or the C3 stop.
    const r = report.checks[id];
    assert.deepEqual([c.counted, c.after], [!r.afterGate && !r.afterStop, r.afterGate ? "gate" : r.afterStop ? "C3 stop" : undefined], id);
  }
  assert.equal(h.verdict.value, report.verdict);
  assert.equal(h.createdAt, report.runAt, "createdAt is the check results' runAt (reruns byte-identical)");
  for (const f of h.files) {
    assert.doesNotMatch(f, /[\\/]/, "file names only");
    assert.ok(existsSync(join(folder, f)), f);
  }
  for (const f of ["check-results.json", "rule-sheet.json", "summary.md"]) assert.ok(h.files.includes(f), f);
  const text = JSON.stringify(h);
  assert.doesNotMatch(text, /\/home\/|\/workspace\/|runFolder/, "no run folder or private path");
}
function caseFolder(id, change = () => {}) {
  const dir = mkdtempSync(join(ROOT, `${id}-`));
  cpSync(join(fixtures, id), dir, { recursive: true });
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const files = { cr: read("check-results.json"), rq: read("run-request.json"), pr: read("plugin-result.json"), rs: read("rule-sheet.json") };
  files.cr.runFolder = "/home/someone/private/run";
  change(files);
  for (const [k, f] of [["cr", "check-results.json"], ["rq", "run-request.json"], ["pr", "plugin-result.json"], ["rs", "rule-sheet.json"]]) writeFileSync(join(dir, f), JSON.stringify(files[k]));
  return dir;
}
const a5Rows = ({ cr, rq }) => {
  cr.checks.C3 = { entries: A5_C3.entries, missingRuleDayShare: cr.checks.C3.missingRuleDayShare, missingRuleDaysRun: "naive" };
  Object.assign(rq, c3Rule(7, 1, "firstAtLeast", rq.range));
};

test("every verdict path writes handover.json (continue, reject at C4, unclear at the C3 stop, unclear by cap); it validates, its sha256 is in the log line; reruns byte-identical", () => {
  for (const [id, change, path] of [["A3", () => {}, "continue"], ["A2", () => {}, "reject at C4"], ["A5", a5Rows, "C3 stop"], ["A4", () => {}, "cap"]]) {
    const dir = caseFolder(id, change);
    const log = join(dir, "verdicts.jsonl");
    const args = ["--results", join(dir, "check-results.json"), "--log", log, "--summary", join(dir, "summary.md")];
    const { report } = run(args);
    if (path === "reject at C4") assert.equal(report.gateFailed, true, id);
    if (path === "C3 stop") assert.equal(report.stoppedAt, "C3", id);
    if (path === "cap") assert.equal(report.verdict, "unclear", id);
    const file = join(dir, "handover.json");
    assert.ok(existsSync(file), `${id} (${path}): handover.json written`);
    const bytes = readFileSync(file);
    const h = JSON.parse(bytes);
    validHandover(h, report, dir);
    assert.equal(report.handoverSha256, sha256(bytes), id);
    assert.equal(JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1)).handoverSha256, sha256(bytes), `${id}: sha256 in the log line`);
    if (path === "C3 stop") {
      assert.deepEqual(h.deviations.c3FlaggedYears.map((y) => [Number(y.year), y.source]), [[2016, "runs"], [2017, "runs"], [2018, "runs"]]);
      for (const y of h.deviations.c3FlaggedYears) assert.equal(typeof y.effectiveDte, "number");
    }
    run(args);
    assert.ok(readFileSync(file).equals(bytes), `${id}: rerun byte-identical`);
  }
});

test("OO ids per role come from plugin-result.json (optional run_id, saved_backtest_id; a slot id marked); absent -> null", () => {
  const dir = caseFolder("A3", ({ pr }) => {
    pr.runs.author.run_id = "RUN-author";
    pr.runs.author.saved_backtest_id = "SLOT-1";
    pr.runs.author.slot = true;
  });
  run(["--results", join(dir, "check-results.json"), "--summary", join(dir, "summary.md")]);
  const h = JSON.parse(readFileSync(join(dir, "handover.json"), "utf8"));
  assert.equal(h.runs.author.runId, "RUN-author");
  assert.equal(h.runs.author.savedBacktestId, "SLOT-1");
  assert.equal(h.runs.author.slot, true);
  assert.equal(h.runs.naive.runId, null);
  assert.equal(h.runs.naive.savedBacktestId, null);
});

test("no verdict, no handover: a refused input writes none (NOT_BUILDABLE stops in triage-run-request.mjs before any file)", () => {
  const dir = caseFolder("A3", ({ rq }) => { rq.flags = null; });
  assert.throws(() => run(["--results", join(dir, "check-results.json")]), /BAD_RUN_REQUEST/);
  assert.ok(!existsSync(join(dir, "handover.json")));
});

// --- the neutral end line ----------------------------------------------------------

const END_LINE = "handover.json in the run folder contains all runs, the rule sheet and the check results for further analysis.";
const OTHER_SKILLS = readdirSync(join(skill, "..")).filter((d) => d !== "is-this-backtest-lambo-or-lada");

test("the summary ends with the neutral handover line, which names no other skill", () => {
  for (const r of [ev(), ev(based(), offBase(true))]) {
    const lines = summary(r, thresholds).trimEnd().split("\n");
    assert.equal(lines.at(-1), END_LINE);
  }
  for (const text of [END_LINE]) {
    for (const n of OTHER_SKILLS) assert.ok(!text.toLowerCase().includes(n.toLowerCase()), `${n} named`);
    for (const re of [/\bdd\b/i, /diligence/i, /is-this-/i]) assert.doesNotMatch(text, re);
  }
});

// --- vendor-numbers line ------------------------------------------------------------

const VENDOR = { winRate: { value: 0.72, quote: "72% winner rate" }, trades: { value: 700, quote: "700 trades" } };

test("vendor numbers stated / not stated -> the line follows Return basis; the verdict is identical with and without it", () => {
  const withV = passing({ vendorNumbers: VENDOR, authorWinRate: 0.7 });
  const without = passing({ authorWinRate: 0.7 });
  const a = ev(withV);
  const b = ev(without);
  for (const k of ["verdict", "checks", "notTested", "stoppedAt", "gateFailed", "exitMix"]) assert.deepEqual(a[k], b[k], k);
  const lineAfterReturnBasis = (r) => { const l = summary(r, thresholds).split("\n"); return l[l.findIndex((x) => x.startsWith("Return basis:")) + 1]; };
  const stated = lineAfterReturnBasis(a);
  assert.match(stated, /^Vendor numbers: /);
  assert.match(stated, /72(\.0)? %/, "stated win rate");
  assert.match(stated, /70(\.0)? %/, "the author run's win rate");
  assert.match(stated, /700/);
  assert.match(stated, /not stated/, "net P/L and date range are not stated");
  assert.match(lineAfterReturnBasis(b), /^Vendor numbers: not stated/);
  assert.ok(a.vendorNumbers && typeof a.vendorNumbers === "object");
  // Inside rule_sheet it stays an unknown field (the rule sheet refuses it).
  const { results, folder } = split(passing(), request());
  folder.ruleSheet.rule_sheet.vendor_numbers = { status: "stated", value: "x" };
  assert.throws(() => evaluate(results, folder, thresholds), /BAD_RULE_SHEET: unknown fields: vendor_numbers/);
});

test("the handover carries the vendor line as data", () => {
  const dir = caseFolder("A3", ({ rs, cr }) => { rs.vendor_numbers = VENDOR; cr.authorWinRate = 0.7; });
  const { report } = run(["--results", join(dir, "check-results.json"), "--summary", join(dir, "summary.md")]);
  const h = JSON.parse(readFileSync(join(dir, "handover.json"), "utf8"));
  assert.deepEqual(h.vendorNumbers, report.vendorNumbers);
  assert.equal(report.verdict, "continue");
});
