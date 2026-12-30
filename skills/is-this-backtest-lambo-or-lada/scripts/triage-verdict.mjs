#!/usr/bin/env node
// Triage verdict for is-this-backtest-lambo-or-lada.
//
// Reads one check-results file (metrics the skill collected from TradeBlocks)
// and, next to it, run-request.json (flags, costs, date range: written by
// triage-run-request.mjs), plugin-result.json (block, run labels, capture ids)
// and rule-sheet.json; applies the shipped thresholds.json, computes the
// C1 (the core fields not stated) from the rule sheet, caps for missing runs,
// and returns the verdict, one append-only JSONL log line and the
// phone-readable summary. The verdict is a pure function of its inputs: no
// clock, no randomness, no network.
//
//   node triage-verdict.mjs --results <file> [--log <jsonl>] [--summary <file>]
//
// Exit 0 with the report as JSON on stdout; on bad input exit 1 with
// "REASON: detail" on stderr.

import {
  readFileSync,
  appendFileSync,
  writeFileSync,
  realpathSync,
  readdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { THRESHOLDS, fail, hasDescription, requireSource, validateRuleSheet } from "./triage-rule-sheet.mjs";

export { THRESHOLDS, hasDescription, validateRuleSheet };

export const SKILL_VERSION = "1.3.0";
// Content hash of this script: identifies the exact verdict logic in the log.
const SCRIPT_SHA256 = createHash("sha256")
  .update(readFileSync(fileURLToPath(import.meta.url)))
  .update(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "triage-rule-sheet.mjs")))
  .digest("hex");

const COSTS_EXAMPLE = "costs: example (not your own)";
const ORDER = ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"];
// The runs besides the checked one that a check reads.
const OTHER_ROLES = { C4: ["naive"], C7: ["cost_2x"], C9: ["stop_tight", "stop_wide"] };
const months = (from, through) => (Date.parse(through) - Date.parse(from)) / 864e5 / 30.4375;

/**
 * C8 metrics from the realistic run's net P&L in full (netPl) and from each
 * later start of the run request (trades opened on or after it); null = not run.
 */
function startDateMetrics(c8, rr, fullPl) {
  const starts = c8?.starts;
  if (!Array.isArray(starts)) return null;
  const dates = starts.map((x) => x?.startDate);
  if (JSON.stringify(dates) !== JSON.stringify(rr.c8Starts) || starts.some((x) => typeof x.netPl !== "number"))
    fail("BAD_RESULTS", `C8 starts are the c8Sql rows unchanged ({ "startDate", "netPl" }), one per later start of the run request: ${rr.c8Starts.join(", ")}`);
  // C8: every start's net P&L and average month stay in the report and log.
  const perStart = starts.map((x) => ({ startDate: x.startDate, netPl: x.netPl, avgMonthPl: x.netPl / months(x.startDate, rr.range.through) }));
  const full = fullPl / months(rr.range.from, rr.range.through);
  return {
    laterStarts: starts.length,
    minLaterStartPl: Math.min(...starts.map((x) => x.netPl)),
    latestStartAvgMonthShare: full > 0 ? perStart.at(-1).avgMonthPl / full : 0,
    fullPl,
    avgMonthPl: full,
    starts: perStart,
  };
}
// C2, C5-C7, C9 from the raw TradeBlocks numbers (the formulas live only here).
const RAW = { C2: ["entries", "firstPeriod", "lastPeriod"], C5: ["plWithoutBestDays", "positiveYearShare"], C6: ["windowNetPl"] };
const month = (p) => (/^\d{4}-\d{2}$/.test(p) ? Number(p.slice(0, 4)) * 12 + Number(p.slice(5)) : NaN);
function fromRaw(id, c, netPl, real, c2Months, range, realSize) {
  if (c?.notRun || !(id in RAW || id === "C7" || id === "C9")) return c;
  if (c?.metrics) fail("BAD_RESULTS", `${id} takes the raw TradeBlocks numbers, not metrics (templates/check-results.json)`);
  if (id === "C2" && c && "trades" in c) fail("BAD_RESULTS", "C2 counts entries, not trades: entries is the runSizes entries of the realistic run (step 4)");
  const missing = (RAW[id] ?? []).filter((k) => c?.[k] === undefined);
  if (missing.length) return c && { notRun: `numbers missing: ${missing.join(", ")}` };
  // A field the agent could not read is null plus notRunReason: a C2 period or the C6 windows leave nothing to compute.
  const why = c?.notRunReason;
  if (why && ((id === "C2" && (c.firstPeriod === null || c.lastPeriod === null)) || (id === "C6" && c.windowNetPl === null))) return { notRun: why };
  const unread = ({ C6: [real], C7: [real, "cost_2x"], C9: [real, "stop_tight", "stop_wide"] }[id] ?? []).find((role) => netPl[role] == null);
  if (unread) return { notRun: `net P&L of the ${unread === real ? "realistic" : unread} run not read (netPl.${unread})` };
  // A keep share is 0 when the realistic run did not make money.
  const keep = (role) => (netPl[real] > 0 ? netPl[role] / netPl[real] : 0);
  if (id === "C2") {
    const months = month(c.lastPeriod) - month(c.firstPeriod) + 1;
    if (!(months > 0)) fail("BAD_RESULTS", "C2 firstPeriod and lastPeriod are get_period_returns periods (YYYY-MM): the realistic run's first and last (one not read: null plus notRunReason)");
    // Entries (distinct open date and time), so one exit group per side is not counted twice.
    if (typeof realSize?.entries === "number" && c.entries !== null && c.entries !== realSize.entries)
      fail("BAD_RESULTS", `C2 entries ${c.entries} is not the runSizes entries of the realistic run (${realSize.entries}): copy it from there`);
    return { metrics: { entries: c.entries, months }, notRunReason: why };
  }
  if (id === "C5") return { metrics: { positiveYearShare: c.positiveYearShare }, notRunReason: why };
  if (id === "C7") return { metrics: { cost2xPl: netPl.cost_2x, cost2xKeepShare: keep("cost_2x") } };
  if (id === "C9")
    return { metrics: { stopTightPl: netPl.stop_tight, stopWidePl: netPl.stop_wide, stopTightKeepShare: keep("stop_tight"), stopWideKeepShare: keep("stop_wide") } };
  const all = c.windowNetPl;
  const day = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!Array.isArray(all) || all.some((x) => typeof x?.name !== "string" || !day(x.start) || !day(x.end) || typeof x.netPl !== "number"))
    fail("BAD_RESULTS", "C6 windowNetPl is one { name, start, end, netPl } per stress window with the realistic run's trades: name and dateRange from stress_test, netPl from get_statistics (leave out a window with no trades)");
  if (typeof c2Months !== "number") return { notRun: "C2 months not read (C6 counts the worst window in average months)" };
  // C6: only windows fully inside the record's range are stress periods of the record.
  const inside = (x) => x.start >= range.from && x.end <= range.through;
  const w = all.filter(inside).map((x) => x.netPl);
  const outside = all.filter((x) => !inside(x));
  const [avgMonth, worst] = [netPl[real] / c2Months, Math.min(0, ...w)];
  // A losing strategy fails the stress test by definition: 99 (> 12, reject) before "no window lost".
  return { metrics: { stressPeriodsInRecord: w.length, worstStressLossInAvgMonths: avgMonth <= 0 ? 99 : worst >= 0 ? 0 : -worst / avgMonth },
    ...(outside.length ? { windowsOutside: outside } : {}) };
}
/**
 * C3 from the c3Sql rows: per year of the open date the share of author entries whose front-leg expiry is
 * not the expected one (exact: open + dte); a year whose expected expiries miss the stated DTE by more than the tolerance
 * on average is flagged (stated DTE not attainable) and left out of that share. The back leg is information only.
 */
function c3FromRows(c, rr, def) {
  if (c?.notRun) return c;
  if (c?.metrics) fail("BAD_RESULTS", "C3 takes the c3Sql rows unchanged (entries) plus missingRuleDayShare, not metrics (templates/check-results.json)");
  if (!c) return c;
  if (!rr.c3Rule) return { notRun: rr.c3RuleNotRun ?? "no c3Rule in run-request.json" };
  const day = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!Array.isArray(c.entries) || c.entries.some((x) => !day(x?.dateOpened) || !day(x.expiry) || !(x.expected === null || day(x.expected)) || !(x.backExpiry == null || day(x.backExpiry))))
    fail("BAD_RESULTS", "C3 entries are the rows of run-request.json c3Sql unchanged ({ dateOpened, expiry, expected, backExpiry }), one per author entry day and expiry");
  // Run_sql returns 100 rows unless asked for more (at most 1000 a call).
  const total = c.entries[0]?.rows;
  if (c.entries.length && !c.entries.every((x) => Number.isInteger(x.rows) && x.rows === total))
    fail("BAD_RESULTS", "C3 entries carry no rows column (an older c3Sql): rerun triage-run-request.mjs and pass its c3Sql");
  if (c.entries.length !== (total ?? 0))
    fail("BAD_RESULTS", `C3 entries are ${c.entries.length} of ${total} rows: run_sql returned only part (default limit 100); pass limit 1000, and above 1000 rows add LIMIT 1000 OFFSET 1000, 2000 … to c3Sql and join the pages`);
  if (c.missingRuleDayShare === undefined) return { notRun: "numbers missing: missingRuleDayShare" };
  if (!c.entries.length) return { notRun: "no author trades in the c3Sql rows" };
  const { dte, selection } = rr.c3Rule.rule;
  const tol = Math.max(def.sparseTolerancePct * dte, def.sparseToleranceMinDays);
  const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const exp = (x) => (selection === "exact" ? new Date(Date.parse(x.dateOpened) + dte * 864e5).toISOString().slice(0, 10) : x.expected);
  const mean = (a) => (a.length ? Math.round((a.reduce((s, v) => s + v, 0) / a.length) * 10) / 10 : null);
  const years = [...new Set(c.entries.map((x) => x.dateOpened.slice(0, 4)))].sort().map((y) => {
    const rows = c.entries.filter((x) => x.dateOpened.startsWith(y)), dtes = rows.filter(exp).map((x) => days(x.dateOpened, exp(x)));
    const flagged = dtes.length > 0 && dtes.reduce((s, v) => s + Math.abs(v - dte), 0) / dtes.length > tol;
    // An entry without an expected expiry counts as a mismatch.
    return { year: Number(y), flagged, effectiveDte: mean(dtes), source: "runs", n: rows.length, mismatch: rows.filter((x) => x.expiry !== exp(x)).length / rows.length };
  });
  const back = c.entries.filter((x) => x.backExpiry && x.backExpiry !== x.expiry).map((x) => days(x.dateOpened, x.backExpiry));
  const kept = years.filter((y) => !y.flagged);
  // Rule days on which no trade could be opened; TradeBlocks has left them out of the share.
  const impossible = c.impossibleRuleDays ?? null;
  if (impossible !== null && !Number.isInteger(impossible)) fail("BAD_RESULTS", "C3 impossibleRuleDays is get_rule_calendar impossibleRuleDays.count, or null when the answer has none");
  return {
    metrics: { maxYearDteMismatchShare: Math.max(0, ...kept.map((y) => y.mismatch)), missingRuleDayShare: c.missingRuleDayShare,
      sparseTradeShare: years.filter((y) => y.flagged).reduce((s, y) => s + y.n, 0) / c.entries.length },
    notRunReason: c.notRunReason,
    c3: { years: years.map(({ year, flagged, effectiveDte, source }) => ({ year, flagged, effectiveDte, source })), statedDte: dte,
      effectiveDte: mean(c.entries.filter((x) => kept.some((y) => x.dateOpened.startsWith(String(y.year))) && exp(x)).map((x) => days(x.dateOpened, exp(x)))),
      ...(back.length ? { backLegDte: mean(back) } : {}), impossibleRuleDays: impossible },
  };
}
// The figures the source states (rule-sheet.json vendor_numbers) next to the author run's; report only.
const VENDOR = ["trades", "winRate", "netPl", "dateRange"];
function vendorLine(v, results, rr) {
  // Report only: the one likely slip, 72 for 72 %, is refused; nothing else decides anything.
  const w = v?.winRate?.value;
  if (w != null && !(w >= 0 && w <= 1)) fail("BAD_RULE_SHEET", `vendor_numbers winRate: ${w} is not a share: 0.72 for 72 % (templates/rule-sheet.json)`);
  const size = results.runSizes?.[results.runs.author];
  const author = { trades: size?.entries ?? null, winRate: results.authorWinRate ?? null, netPl: results.netPl?.author ?? null, dateRange: `${rr.range.from} to ${rr.range.through}` };
  return Object.fromEntries(VENDOR.map((k) => [k, { stated: v?.[k]?.value ?? null, quote: v?.[k]?.quote ?? null, authorRun: author[k] }]));
}
// The checks beside which the gain per trade is shown with its interval, and whose.
const PER_TRADE = { C4: ["naive"], C7: ["cost_2x"], C9: ["stop_tight", "stop_wide"] };
/** C4's rules: against the naive version, or against zero when the strategy already is that version. */
export const rulesOf = (id, def, alone) => (id === "C4" && alone ? { ...def, ...def.authorIsNaive } : def);
const NO_STATS = (role) => `get_trade_inference of the ${role} run not read (tradeInference.${role})`;
/** How many best days C5 leaves out: 10, in a record with fewer than 400 closing days 2.5 % of them, at least 3; half of them for the reject rule. */
export function bestDays(closingDays) {
  const all = closingDays === null ? 10 : Math.min(10, Math.max(3, Math.round(0.025 * closingDays)));
  return { half: Math.floor(all / 2), all, closingDays };
}
/** C5 from the get_statistics plWithoutBestDays rows (topDays 1 to 10) at the numbers of days this record's length gives. */
function withBestDays(supplied, raw, stats, realRole) {
  if (!supplied?.metrics) return supplied;
  if (!stats.bestDays) return { notRun: NO_STATS(realRole) };
  const rows = raw.plWithoutBestDays, { half, all } = stats.bestDays;
  const none = { ...supplied, bestDays: stats.bestDays, metrics: { plWithoutBestHalf: null, bestDaysShare: null, ...supplied.metrics } };
  if (rows === null && supplied.notRunReason) return none;
  const at = (n) => (Array.isArray(rows) ? rows.find((r) => r?.n === n) : undefined);
  if (typeof at(half)?.pl !== "number" || at(all)?.shareOfTotal === undefined)
    fail("BAD_RESULTS", `C5 plWithoutBestDays are the get_statistics rows unchanged ({ n, pl, shareOfTotal }) for topDays 1 to 10; this record needs n ${half} and ${all}`);
  // TradeBlocks returns shareOfTotal null when the total is not positive: all of it rests on the best days.
  const share = at(all).shareOfTotal;
  return { ...none, metrics: { plWithoutBestHalf: at(half).pl, bestDaysShare: share ?? 1, ...supplied.metrics }, ...(share === null ? { totalNotPositive: true } : {}) };
}
/**
 * The get_trade_inference answers in check-results.json tradeInference, per role plus latestStart: the gain per trade with
 * its interval, the realistic run's trend and closing days. declineP is the two-sided p when the line falls, else 1; goneP is
 * the same p when it also ends at or below zero, else 1. An answer whose net P&L is not the run's is refused.
 * { notOffered: true } stands for a TradeBlocks version without the tool.
 */
export function inference(results, realRole) {
  const out = { perTrade: {}, trend: null };
  // A TradeBlocks version without the tool: C5 leaves out 10 days as before, the trend is not tested.
  if (results.tradeInference?.notOffered === true) {
    if (Object.keys(results.tradeInference).length > 1) fail("BAD_RESULTS", "tradeInference holds answers and notOffered: notOffered is only for a TradeBlocks version without get_trade_inference");
    return { ...out, notOffered: true, bestDays: bestDays(null), trendNotRun: "this TradeBlocks version has no get_trade_inference" };
  }
  for (const [key, x] of Object.entries(results.tradeInference ?? {})) {
    if (x == null) continue;
    if (![x.meanPerEntry, x.entries, x.closingDays].every(Number.isFinite) || ![x.ci?.low, x.ci?.high].every((v) => v === null || Number.isFinite(v)) || x.trend === undefined)
      fail("BAD_RESULTS", `tradeInference.${key} is the get_trade_inference answer unchanged ({ entries, closingDays, netPl, meanPerEntry, ci, trend, ... })`);
    if (typeof results.netPl?.[key] === "number" && Math.abs(results.netPl[key] - x.netPl) > 0.01)
      fail("BAD_RESULTS", `tradeInference.${key} has a net P&L of ${x.netPl}, get_statistics ${results.netPl[key]}: it is not the answer for that run's whole record`);
    const per = { mean: x.meanPerEntry, low: x.ci.low, high: x.ci.high, trades: x.entries };
    if (key === "latestStart") out.latestStart = per;
    else out.perTrade[key] = per;
    if (key !== realRole) continue;
    out.bestDays = bestDays(x.closingDays);
    const t = x.trend, falls = t && t.slopePerYear < 0;
    if (t) out.trend = { slopePerYear: t.slopePerYear, endOfLine: t.endOfLine, p: t.pValue, declineP: falls ? t.pValue : 1, goneP: falls && t.endOfLine <= 0 ? t.pValue : 1 };
    else out.trendNotRun = `${x.entryDays} entry days, ${x.minEntryDays} needed for a trend`;
  }
  return out;
}
const SEVERITY = { pass: 0, cap: 1, reject: 2 };
const OPS = {
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};

// ---------------------------------------------------------------------------
// C1: core fields not stated
// ---------------------------------------------------------------------------

/** Every core field not stated (assumed, n/a or missing from the sheet) counts as assumed; no score. */
export function coreNotStated(ruleSheet, c1) {
  // ValidateRuleSheet has refused unknown fields and statuses.
  const assumedCore = c1.coreFields.filter((f) => ruleSheet?.[f]?.status !== "stated");
  return { assumedCoreFields: assumedCore.length, assumedCore };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/**
 * Apply a check's rules. A metric that is absent makes the whole check not
 * run; a metric that is explicitly null means only that part could not run:
 * its rule is skipped, the check is capped, the other rules still apply.
 */
function applyRules(rules, metrics) {
  const missing = rules
    .map((r) => r.metric)
    .filter((m) => metrics?.[m] === undefined);
  if (missing.length > 0)
    return { outcome: null, missing, notRunParts: [], triggered: [] };
  const notRunParts = rules
    .map((r) => r.metric)
    .filter((m) => metrics[m] === null);
  const bad = rules
    .map((r) => r.metric)
    .filter((m) => metrics[m] !== null && typeof metrics[m] !== "number");
  if (bad.length > 0)
    fail("BAD_RESULTS", `metrics must be numbers or null: ${bad.join(", ")}`);
  const triggered = rules.filter(
    (r) => metrics[r.metric] !== null && OPS[r.op](metrics[r.metric], r.value),
  );
  let outcome = triggered.reduce(
    (worst, r) => (SEVERITY[r.outcome] > SEVERITY[worst] ? r.outcome : worst),
    "pass",
  );
  if (notRunParts.length > 0 && SEVERITY[outcome] < SEVERITY.cap)
    outcome = "cap";
  return { outcome, missing: [], notRunParts, triggered };
}

function notRun(reason) {
  return { status: "not_run", outcome: "cap", reason };
}

const EXIT_CLASSES = [
  ["profit_target", /profit/i],
  ["stop", /stop/i],
  ["expiry", /expir/i],
  // Word-anchored: "Conditional" and "Submitted" contain "dit"/"mit" but are no time exits.
  ["time", /\btime\b|\bdte\b|\bdit\b|\bmit\b/i],
];
// Option Omega closes a position still open at the end of the range as
// "Backtest Completed" (closeOpenTradesAtTestCompletion). One such exit per
// run is the end of the test, not a trading decision: it is left out of the
// mix. Any further one counts as "other".
const END_OF_TEST = /backtest completed/i;

/** Exit-reason counts by class (profit target, stop, expiry, time, other). */
function exitClasses(counts) {
  const out = { profit_target: 0, stop: 0, expiry: 0, time: 0, other: 0 };
  let endOfTestLeft = 1;
  for (const [reason, n] of Object.entries(counts)) {
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
      fail(
        "BAD_RESULTS",
        `exit-reason count for ${JSON.stringify(reason)} must be a number`,
      );
    }
    let count = n;
    if (END_OF_TEST.test(reason)) {
      const neutral = Math.min(count, endOfTestLeft);
      endOfTestLeft -= neutral;
      count -= neutral;
    }
    const cls = EXIT_CLASSES.find(([, re]) => re.test(reason))?.[0] ?? "other";
    out[cls] += count;
  }
  return out;
}

/**
 * Difference in exit-reason share between author and author_base per class, over the exit classes `compared` (all by
 * default). Only a closing-order profit exit whose profit-target share drops by more than the guard value
 * changes the strategy (C4-C9 not run); any other difference is reported per class as a finding.
 */
export function compareExitMix(author, authorBase, rule, compared = null, closingOrder = false) {
  const a = exitClasses(author);
  const b = exitClasses(authorBase);
  const ta = Object.values(a).reduce((x, y) => x + y, 0);
  const tb = Object.values(b).reduce((x, y) => x + y, 0);
  if (ta === 0 || tb === 0) {
    return {
      status: "not_run",
      reason: "no exit reasons counted for the author run or the realistic run (author_base)",
    };
  }
  // Exit mix: nothing to compare when every compared class is 0 on both runs (no cap).
  if (compared && compared.every((k) => a[k] === 0 && b[k] === 0))
    return { status: "not_compared", reason: "no profit-target or time exits to compare", compared, author: a, authorBase: b };
  const diffs = Object.fromEntries(
    (compared ?? Object.keys(a)).map((k) => [k, Math.abs(a[k] / ta - b[k] / tb)]),
  );
  const profitTargetDrop = a.profit_target / ta - b.profit_target / tb;
  const changed = closingOrder && OPS[rule.op](profitTargetDrop, rule.value);
  return {
    status: changed ? "changed" : "same",
    profitTargetDrop,
    shareDiff: diffs,
    ...(compared ? { compared } : {}),
    author: a,
    authorBase: b,
    ...(changed
      ? {
          reason:
            "the closing-order profit target fills less often on the realistic run (author_base), which does not trade like the author run",
        }
      : {}),
  };
}

/**
 * Evaluate one check-results object against the run folder's run request,
 * plugin result and rule sheet, and the thresholds.
 * Returns the full report (verdict, per-check rows, not-tested list).
 */
export function evaluate(checkResults, { runRequest: rr, pluginResult: pr, ruleSheet: rs }, thresholds, { thresholdsSha256 = null } = {}) {
  if (!checkResults || typeof checkResults !== "object")
    fail("BAD_RESULTS", "not an object");
  if (
    typeof rr?.flags?.author_costs_match_base !== "boolean" ||
    typeof rr.flags.author_without_intra_minute !== "boolean" ||
    typeof rr.flags.author_has_stop !== "boolean" ||
    !Array.isArray(rr.c8Starts) ||
    typeof rr.costsExample !== "boolean" ||
    typeof rr.range?.from !== "string" ||
    typeof rr.range?.through !== "string" ||
    !Array.isArray(rr.zeroCostFields) ||
    !Array.isArray(rr.runs)
  ) {
    fail("BAD_RUN_REQUEST", "run-request.json is not the output of triage-run-request.mjs: rerun it with --run-folder");
  }
  // An exit mix is compared only knowing whether the author has a closing-order profit exit.
  if (pr?.runs?.author_base && typeof rr.flags.author_closing_order_profit_exit !== "boolean")
    fail("BAD_RUN_REQUEST", "flags.author_closing_order_profit_exit missing: run-request.json is from an older triage-run-request.mjs; rerun it with --run-folder");
  // One block; each run with the label the run request gave it and its capture id.
  const bad = (d) => fail("BAD_PLUGIN_RESULT", d);
  if (typeof pr?.block_id !== "string" || pr.block_id === "") bad("block_id is required");
  const asked = Object.fromEntries(rr.runs.map((r) => [r.role, r.label]));
  for (const [role, v] of Object.entries(pr.runs ?? {})) {
    if (!(role in asked)) bad(`${role}: the run request did not ask for this run`);
    if (v?.label !== asked[role]) bad(`${role}: label ${JSON.stringify(v?.label)} is not the run request's ${JSON.stringify(asked[role])}`);
    if (typeof v.capture_id !== "string" || v.capture_id === "") bad(`${role}: capture_id (the run's oo-capture id) is required`);
    for (const k of ["run_id", "saved_backtest_id"]) if (k in v && typeof v[k] !== "string") bad(`${role}: ${k} is the Option Omega id as a string, or left out`);
  }
  const pick = (k) => Object.fromEntries(Object.entries(pr.runs ?? {}).map(([role, v]) => [role, v[k]]));
  // What identifies the runs comes from the run folder's files: a copy in the check results is overwritten.
  const results = {
    ...checkResults,
    runs: pick("label"),
    blockId: pr.block_id,
    captureIds: pick("capture_id"),
    source: rs?.source ?? null,
    ruleSheet: rs?.rule_sheet,
    variantsTried: rs?.variants_tried ?? null,
  };
  const authorCostsMatchBase = rr.flags.author_costs_match_base;
  const vendorNumbers = vendorLine(rs?.vendor_numbers, results, rr);
  // The author run without intra-minute stops, every check run with them.
  const authorWithoutIntraMinute = rr.flags.author_without_intra_minute;
  const runs = results.runs;
  if (!runs.author)
    fail("NO_AUTHOR_RUN", "the author run is required for any triage");
  validateRuleSheet(results.ruleSheet, thresholds.checks.C1);
  requireSource(results.ruleSheet, results.source);
  // C3: missing rule days come from the run the run request names (naive when the author skips rule days on purpose).
  const c3 = results.checks?.C3;
  if (typeof rr.c3MissingDaysRun === "string" && typeof c3?.missingRuleDayShare === "number" && c3.missingRuleDaysRun !== rr.c3MissingDaysRun)
    fail("BAD_RESULTS", `C3 missingRuleDayShare must be read from the ${rr.c3MissingDaysRun} run (run-request.json c3MissingDaysRun); got ${JSON.stringify(c3.missingRuleDaysRun ?? null)} as missingRuleDaysRun: call get_rule_calendar on that run and name it, or set missingRuleDayShare null with a notRunReason if that run does not exist`);
  if (!results.runSizes || typeof results.runSizes !== "object") {
    fail(
      "BAD_RESULTS",
      "runSizes (distinct contract counts per run label) is required",
    );
  }
  for (const [label, size] of Object.entries(results.runSizes)) {
    if (!Number.isInteger(size?.n) || !(size.contracts === null || typeof size.contracts === "number") || !(size.entries === undefined || Number.isInteger(size.entries)))
      fail("BAD_RESULTS", `runSizes: ${label} needs { n, contracts, entries } (the run_sql in step 4)`);
  }

  // Every check but C3 reads the realistic run, on the user's base costs: author_base
  // replaces the author run when the author's own costs differ from the base scenario.
  // Also when the author run is without intra-minute stops on the base costs.
  const realisticBase = !authorCostsMatchBase || authorWithoutIntraMinute;
  const costBasis = !realisticBase
    ? { status: "base", checkedRun: runs.author }
    : runs.author_base
      ? { status: "base", checkedRun: runs.author_base, replaces: runs.author }
      : {
          status: "not_base",
          checkedRun: runs.author,
          reason: `author run is ${authorCostsMatchBase ? "without intra-minute stops" : "not on the base cost scenario"} and the realistic run (author_base) is missing`,
        };

  // author_base must trade like the author run: re-costing must not change the
  // exit-reason mix (e.g. a closing-order target that fills only at 0 slippage).
  const exitMix = !runs.author_base
    ? { status: "n/a" }
    : results.exitMix?.author && results.exitMix?.authorBase
      ? compareExitMix(
          results.exitMix.author,
          results.exitMix.authorBase,
          thresholds.exitMix,
          // Intra-minute stops alone move exits between stop and expiry.
          authorWithoutIntraMinute ? ["profit_target", "time"] : null,
          rr.flags.author_closing_order_profit_exit,
        )
      : {
          status: "not_run",
          reason: "exit-reason counts of the author run and the realistic run (author_base) not read",
        };

  const netPl = results.netPl ?? {};
  for (const [role, v] of Object.entries(netPl))
    if (v !== null && typeof v !== "number") fail("BAD_RESULTS", `netPl.${role} must be get_statistics netPl (a number) of that run, or null`);
  const realRole = realisticBase ? "author_base" : "author";
  const c2 = fromRaw("C2", results.checks?.C2, netPl, realRole, undefined, rr.range, results.runSizes[costBasis.checkedRun]);
  const rows = {};
  // Already its own naive version: nothing simpler to beat, so C4 asks whether its gain after costs is above zero.
  const alone = rr.flags.author_is_naive === true;
  const stats = inference(results, realRole);
  for (const id of ORDER) {
    const def = rulesOf(id, thresholds.checks[id], alone);
    const zeroGate = id === "C4" && alone, own = stats.perTrade[realRole];
    // Without the tool the mean is still known (net P&L by entries), only its interval is not.
    const plain = zeroGate && stats.notOffered && typeof netPl[realRole] === "number" && results.runSizes[costBasis.checkedRun]?.entries > 0;
    let supplied = plain ? { metrics: { point: netPl[realRole] / results.runSizes[costBasis.checkedRun].entries, ciLow: null, ciHigh: null }, notRunReason: "no interval: this TradeBlocks version has no get_trade_inference" }
      : zeroGate ? (own ? { metrics: { point: own.mean, ciLow: own.low, ciHigh: own.high }, notRunReason: "too few trades for an interval" } : { notRun: NO_STATS(realRole) })
      : id === "C10" ? (stats.trend ? { metrics: stats.trend } : { notRun: NO_STATS(realRole) }) : id === "C2" ? c2 : id === "C3" ? c3FromRows(results.checks?.C3, rr, def) : fromRaw(id, results.checks?.[id], netPl, realRole, c2?.metrics?.months, rr.range);
    if (id === "C5") supplied = withBestDays(supplied, results.checks?.C5, stats, realRole);
    // C2 fixed size: the realistic run's distinct contract counts from runSizes.
    const checkedSize = results.runSizes[costBasis.checkedRun];
    if (id === "C2" && supplied?.metrics)
      supplied = { ...supplied, metrics: { ...supplied.metrics, distinctContractCounts: checkedSize?.n } };
    if (id === "C8" && supplied && !supplied.notRun && rr.c8Starts.length) supplied = netPl[realRole] == null ? { notRun: `net P&L of the realistic run not read (netPl.${realRole})` } : { metrics: startDateMetrics(supplied, rr, netPl[realRole]) ?? undefined };
    let row;
    // Off the base costs without author_base, every cost-dependent check would
    // compare runs at different costs: not run (C2 and C3 do not depend on costs).
    const costDependent = ["C4", "C5", "C6", "C7", "C8", "C9", "C10"].includes(id);
    // The first run this check needs that is missing, not read or not at the realistic run's size.
    const gap = (zeroGate ? [] : OTHER_ROLES[id] ?? []).map((role) => {
      const size = results.runSizes[runs[role]];
      if (!runs[role]) return `${role} run missing`;
      if (size === undefined) return `contract counts of the ${role} run not read`;
      if (size.n !== 1) return `${role} run is not on fixed size (${size.n} contract counts)`;
      // The same count on every run a check uses.
      if (size.contracts !== checkedSize?.contracts) return `${role} run trades ${size.contracts} contracts per entry, the realistic run ${checkedSize?.contracts}`;
      return null;
    }).find(Boolean);
    if (id === "C9" && !rr.flags.author_has_stop) {
      row = { status: "n/a", outcome: "pass", reason: "no stop in the author settings" };
    } else if (id === "C8" && rr.c8Starts.length === 0) {
      // C2 accepts 24 months, so a shorter record is listed as not tested, never capped.
      row = { status: "skipped", outcome: "pass", reason: "record under 30 months: no later start leaves 24 months" };
    } else if (id === "C10" && stats.trendNotRun) {
      row = { status: "skipped", outcome: "pass", reason: stats.trendNotRun };
    } else if (costDependent && costBasis.status !== "base") {
      row = notRun(`realistic run (author_base) missing (author run ${authorCostsMatchBase ? "without intra-minute stops" : "off base costs"})`);
    } else if (costDependent && exitMix.status === "changed") {
      // author_base is a different strategy, not the author's on other costs.
      row = notRun(
        "exit mix changed by re-costing (the realistic run, author_base, does not trade like the author run)",
      );
    } else if (gap) {
      row = notRun(gap);
    } else if (id === "C1") {
      if (!hasDescription(results.source)) {
        row = {
          status: "skipped",
          outcome: "pass",
          reason: "no source description supplied",
        };
      } else {
        const c1 = coreNotStated(results.ruleSheet, def);
        const { outcome, triggered } = applyRules(def.rules, c1);
        row = { status: "run", outcome, metrics: c1, triggered };
      }
    } else if (!supplied || supplied.notRun) {
      row = notRun(supplied?.notRun ?? "no result supplied");
    } else {
      const { outcome, missing, notRunParts, triggered } = applyRules(
        def.rules,
        supplied.metrics,
      );
      row =
        outcome === null
          ? notRun(`metrics missing: ${missing.join(", ")}`)
          : {
              status: notRunParts.length > 0 ? "partial" : "run",
              outcome,
              metrics: supplied.metrics,
              triggered,
              ...(supplied.totalNotPositive ? { totalNotPositive: true } : {}),
              ...(supplied.bestDays ? { bestDays: supplied.bestDays } : {}),
              ...(supplied.c3 ?? {}),
              ...(supplied.windowsOutside ? { windowsOutside: supplied.windowsOutside.map(({ name, start, end }) => ({ name, start, end })) } : {}),
              ...(notRunParts.length > 0
                ? {
                    reason:
                      supplied.notRunReason ??
                      `not run: ${notRunParts.join(", ")}`,
                  }
                : {}),
            };
    }

    // Guard: an interval that excludes its own point estimate is unreliable.
    if (id === "C4" && !zeroGate && (row.status === "run" || row.status === "partial")) {
      const { point, ciLow, ciHigh } = row.metrics;
      const bounds = [ciLow, ciHigh].every((b) => typeof b === "number");
      if (!bounds || point < ciLow || point > ciHigh) {
        row.unreliable = bounds
          ? "bootstrap interval excludes its own point estimate"
          : "bootstrap interval bound missing";
        // An unreliable interval caps C4, never rejects (no gate).
        row.outcome = "cap";
      }
    }
    // Coverage: without each run's backtest range TradeBlocks trims the flat
    // days to the common traded window, which is biased toward reject.
    if (id === "C4" && !zeroGate && (row.status === "run" || row.status === "partial")) {
      const cov = results.c4Coverage;
      const why =
        cov == null
          ? "C4 coverage not recorded"
          : cov.source !== "caller"
            ? `C4 coverage source ${JSON.stringify(cov.source)}, not the backtest ranges: flat days limited to the common traded window`
            : null;
      if (why) {
        // At most cap: a reject cannot stand on a trimmed window either.
        row.outcome = "cap";
        row.reason = row.reason ? `${row.reason}; ${why}` : why;
      }
    }
    // An explicit 0 slippage in the base scenario makes C7 meaningless.
    const zeroSlip = rr.zeroCostFields.filter((f) => /Slippage$/.test(f));
    if (id === "C7" && zeroSlip.length > 0 && row.status === "run") {
      if (SEVERITY[row.outcome] < SEVERITY.cap) row.outcome = "cap";
      row.reason = `slippage 0 in the base scenario: ${zeroSlip.join(", ")}`;
    }
    // Example costs say nothing about the user's own costs.
    if (id === "C7" && rr.costsExample && row.status === "run") {
      if (SEVERITY[row.outcome] < SEVERITY.cap) row.outcome = "cap";
      row.reason = row.reason ? `${row.reason}; ${COSTS_EXAMPLE}` : COSTS_EXAMPLE;
    }
    // Shown only: the gain per trade with its 95 % interval, of the realistic run and the runs the check reads.
    if (row.metrics && !zeroGate) {
      const shown = id === "C8" ? { [`from ${rr.c8Starts.at(-1)}`]: stats.latestStart } : Object.fromEntries((PER_TRADE[id] ?? []).map((role) => [role, stats.perTrade[role]]));
      const known = Object.entries(shown).filter(([, x]) => x);
      if (known.length) row.perTrade = { ...(own ? { "realistic run": own } : {}), ...Object.fromEntries(known) };
    }
    row.name = def.name;
    rows[id] = row;
  }

  // Data check (step 4): a C3 cap means the backtest is not the strategy. The triage stops
  // with unclear; later checks are logged, not counted, and never reject.
  // Only a triggered rule stops; a part that could not run (no naive run)
  // caps the verdict without stopping.
  let stoppedAt = null;
  if ((rows.C3.triggered ?? []).length > 0) {
    stoppedAt = "C3";
    for (const id of ORDER.slice(ORDER.indexOf("C3") + 1))
      rows[id].afterStop = true;
  }
  // Gate: a C4 reject stops the triage; later checks are logged, not counted.
  const gateFailed = stoppedAt === null && rows.C4.outcome === "reject";
  // The gate's hint (the naive version was no worse) only when that version made money.
  if (gateFailed && netPl.naive > 0) rows.C4.hint = `the naive version made ${fmt(netPl.naive, "USD")}; this strategy did not beat it.`;
  if (gateFailed) {
    for (const id of ORDER.slice(ORDER.indexOf("C4") + 1))
      rows[id].afterGate = true;
  }
  const counted = ORDER.filter(
    (id) => !rows[id].afterGate && !rows[id].afterStop,
  ).map((id) => rows[id]);
  const capped =
    counted.some((r) => r.outcome === "cap") ||
    exitMix.status === "not_run";
  const verdict = counted.some((r) => r.outcome === "reject")
    ? "reject"
    : capped
      ? "unclear"
      : "continue";

  const notTested = ORDER.filter((id) =>
    ["not_run", "partial", "skipped"].includes(
      rows[id].status,
    ),
  ).map((id) => ({
    id,
    name: rows[id].name,
    status: rows[id].status,
    reason: rows[id].reason,
  }));
  // Off base costs or with a changed exit mix, C4-C9 are listed as not run already.
  if (exitMix.status === "not_run") {
    notTested.unshift({
      id: "exitMix",
      name: "realistic run trades like the author run",
      status: exitMix.status,
      reason: exitMix.reason,
    });
  }
  // Never testable from a trade log; one list for the summary, the log and handover.json.
  notTested.push({ id: "liquidity", name: "liquidity at size", status: "not_run", reason: "no historical volume, open interest or depth in TradeBlocks or Option Omega" });

  return {
    case: results.case ?? null,
    runAt: results.runAt ?? null,
    source: results.source ?? null,
    runs,
    blockId: results.blockId,
    costs: { base: rr.baseScenario ?? null, cost2x: rr.cost2xName ?? null, values: rr.costs ?? null },
    costsSource: rr.costsExample ? "example (not your own)" : "own",
    ruleSheet: results.ruleSheet ?? null,
    variantsTried: results.variantsTried ?? null,
    verdict,
    light: { continue: "green", unclear: "yellow", reject: "red" }[verdict],
    gateFailed,
    stoppedAt,
    authorIsNaive: alone,
    costBasis,
    authorWithoutIntraMinute,
    exitMix,
    c4Coverage: results.c4Coverage ?? null,
    range: rr.range ?? null,
    returnBasis: rr.returnBasis ?? null,
    vendorNumbers,
    runSizes: results.runSizes,
    zeroCostFields: rr.zeroCostFields,
    checks: rows,
    notTested,
    thresholdsVersion: thresholds.version,
    thresholdsSha256,
    versions: {
      ...(results.versions ?? {}),
      skill: SKILL_VERSION,
      verdictScriptSha256: SCRIPT_SHA256,
    },
    captureIds: results.captureIds,
    runFolder: results.runFolder ?? null,
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

/** One JSONL log line: the full report. Deterministic: no clock; the caller supplies runAt. */
export const logLine = (report) => JSON.stringify(report);

function fmt(value, unit) {
  if (typeof value !== "number") return String(value);
  if (unit === "share") return `${(value * 100).toFixed(1)} %`;
  if (["USD", "USD/day", "USD/trade"].includes(unit))
    return `${value.toFixed(2)} ${unit}`;
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

// C6's 99 stands for a non-positive average month of the realistic run.
const c6Note = (id, metric, value) =>
  id === "C6" && metric === "worstStressLossInAvgMonths" && value === 99 ? " (average month not positive)" : "";

/** "45.21 USD [6.31, 82.84]" of { mean, low, high }. */
export const band = (x) => `${fmt(x.mean, "USD")} [${typeof x.low === "number" && typeof x.high === "number" ? `${x.low.toFixed(2)}, ${x.high.toFixed(2)}` : "too few trades"}]`;

/** What Option Omega's percentage figures rest on; the checks use dollars at fixed size. */
function returnBasis(rb) {
  const yn = (v) => (v == null ? "not stated" : v ? "yes" : "no");
  const pct = rb?.allocationPercentage > 0;
  const n = rb?.maxContractsPerTrade;
  const sizing = pct ? `sizing by ${rb.allocationPercentage} % of account` : `${n ?? "?"} contract${n === 1 ? "" : "s"} per entry`;
  const funds = typeof rb?.startingFunds === "number" ? `$${rb.startingFunds.toLocaleString("en-US")}` : "not stated";
  return `Return basis: starting funds ${funds}${rb?.startingFundsAssumed ? " (assumed)" : ""}; ${sizing}; margin ignored: ${yn(rb?.ignoreMarginRequirements)}; compounding: ${rb ? yn(pct) : "not stated"}; ` +
    "all checks use dollars per trade at fixed size, so Option Omega's percentage figures depend on that basis.";
}

export const NOT_ADVICE = "Not advice: this rates evidence from past data. It is no recommendation to buy, sell or hold anything; the decision is yours.";

/** Phone-readable summary. */
export function summary(report, thresholds) {
  const lines = [];
  const src = report.source;
  lines.push(
    src?.ref
      ? `Source: ${src.ref}`
      : `Source: not given (fidelity to a source not checked)`,
  );
  const icon = { green: "🟢", yellow: "🟡", red: "🔴" }[report.light];
  lines.push(`${icon} Verdict: ${report.verdict.toUpperCase()}`);
  lines.push(NOT_ADVICE);
  if (report.stoppedAt === "C3") {
    // Flagged years holding most trades are a listing limit, not rules to fix.
    const sparse = report.checks.C3.triggered.every((t) => t.metric === "sparseTradeShare");
    lines.push(sparse
      ? "Stopped at the data check (step 4): the stated DTE is not attainable with the expiries seen in the runs for most of the record (C3); this is not a verdict on the strategy."
      : "Stopped at the data check (step 4): the backtest does not trade the stated rules (C3). Fix the rules and rerun; this is not a verdict on the strategy.");
  }
  lines.push(
    report.costBasis.status === "base"
      ? `Costs: checks read the realistic run ${report.costBasis.checkedRun} (the author's settings on the base cost scenario).`
      : `Costs: ${report.costBasis.reason}; verdict capped.`,
  );
  if (report.costsSource !== "own") {
    lines.push(
      `⚠️ ${COSTS_EXAMPLE}: the skill's example scenario, not your own costs; C7 capped unless it rejects. Give your own cost file for a verdict on your costs.`,
    );
  }
  if (report.zeroCostFields.length > 0) {
    lines.push(
      `Zero cost fields: ${report.zeroCostFields.join(", ")} (explicit 0 in the cost file).`,
    );
  }
  if (report.authorWithoutIntraMinute) {
    lines.push("Stops: author without intra-minute, check runs with (Option Omega's minute stops are too positive).");
  }
  const perClass = (m) => Object.entries(m.shareDiff).filter(([, d]) => d > 0).map(([k, d]) => `${k.replace("_", " ")} ${fmt(d, "share")}`).join(", ") || "none";
  if (report.exitMix.status === "changed") {
    lines.push(
      `Exit mix: the closing-order profit target's share drops by ${fmt(report.exitMix.profitTargetDrop, "share")} on the realistic run (author_base), more than ${fmt(thresholds.exitMix.value, "share")}: it is a different strategy, C4-C9 not run.`,
    );
  } else if (report.exitMix.status === "same") {
    lines.push(`Exit mix: share difference realistic vs author run per class: ${perClass(report.exitMix)}; a finding only (C4-C9 stop only when a closing-order profit target's share drops by more than ${fmt(thresholds.exitMix.value, "share")}).`);
  } else if (report.exitMix.status === "not_run") {
    lines.push(`Exit mix: ${report.exitMix.reason}; verdict capped.`);
  } else if (report.exitMix.status === "not_compared") {
    lines.push(`Exit mix: not compared: ${report.exitMix.reason}.`);
  }
  lines.push(returnBasis(report.returnBasis));
  lines.push(vendorText(report.vendorNumbers));
  if (report.c4Coverage?.source === "caller")
    lines.push(`C4 coverage: both runs' backtest range ${report.range.from} to ${report.range.through}; days without a position count as 0 only inside it.`);
  lines.push("");
  for (const id of ORDER) {
    const r = report.checks[id];
    const def = rulesOf(id, thresholds.checks[id], report.authorIsNaive);
    let detail;
    if (id === "C1" && r.status === "run") {
      // The core fields not stated by name (no score).
      const a = r.metrics.assumedCore;
      detail = a.length
        ? `core field${a.length > 1 ? "s" : ""} assumed: ${a.join(", ")} (cap if any core field is assumed)`
        : "no core field assumed (cap if any core field is assumed)";
    } else if (r.status === "run" || r.status === "partial") {
      detail = def.rules
        .map((rule) =>
          r.metrics[rule.metric] === null
            ? `${rule.metric} not run`
            : id === "C5" && rule.metric === "bestDaysShare" && r.totalNotPositive
              ? `bestDaysShare n/a (total not positive, counted above the cap) (${rule.outcome} if ${rule.op} ${fmt(rule.value, rule.unit)})`
              : `${rule.metric} ${fmt(r.metrics[rule.metric], rule.unit)}${c6Note(id, rule.metric, r.metrics[rule.metric])} (${rule.outcome} if ${rule.op} ${fmt(rule.value, rule.unit)})`,
        )
        .join("; ");
      if (r.status === "partial") detail += ` — ${r.reason}`;
      // C3: the expected expiry is the first one seen in the runs at or above the stated DTE (exact: the stated DTE).
      if (id === "C3" && r.years) detail += `; front leg effective DTE ${r.effectiveDte ?? "n/a"} for stated ${r.statedDte} (expected expiry from the expiries seen in the runs)${r.backLegDte != null ? `; back leg DTE ${r.backLegDte} (information only)` : ""}`;
    } else {
      detail = `${r.status.replace("_", " ")}: ${r.reason}`;
    }
    const tag = r.afterGate
      ? " [after failed gate, not counted]"
      : r.afterStop
        ? " [after the C3 stop, not counted]"
        : "";
    const flag = r.unreliable ? ` ⚠ ${r.unreliable}` : "";
    lines.push(
      `${id} ${r.name}: ${r.outcome.toUpperCase()}${tag} — ${detail}${flag}`,
    );
    if (r.bestDays) lines.push(`  Best days left out: ${r.bestDays.half} (plWithoutBestHalf) and ${r.bestDays.all} (bestDaysShare)${r.bestDays.closingDays === null ? "" : ` of ${r.bestDays.closingDays} closing days`}.`);
    if (r.perTrade) lines.push(`  Gain per trade with its 95 % interval (information only): ${Object.entries(r.perTrade).map(([k, x]) => `${k} ${band(x)}`).join("; ")}.`);
    if (id === "C10" && r.metrics) lines.push(`  ${trendText(r.metrics)}.`);
    if (r.hint) lines.push(`  Hint: ${r.hint}`);
    if (r.impossibleRuleDays > 0) lines.push(`  Not counted as missing: ${r.impossibleRuleDays} rule days on which no trade could be opened (an expiry on a weekend or holiday, or an entry after an early close).`);
    if (r.impossibleRuleDays === null) lines.push("  This TradeBlocks version does not leave out days on which no trade could be opened (holiday expiry, early close), so missingRuleDayShare may be too high.");
    const flagged = (r.years ?? []).filter((y) => y.flagged);
    if (flagged.length) lines.push(`  Stated DTE ${r.statedDte} not attainable with the expiries seen in the runs, left out of the mismatch share: ${flagged.map((y) => `${y.year} (effective DTE ${y.effectiveDte})`).join(", ")}.`);
    if (r.windowsOutside) lines.push(`  Outside the record, not counted: ${r.windowsOutside.map((x) => `${x.name} (${x.start} to ${x.end})`).join(", ")}.`);
  }
  if (report.ruleSheet) {
    lines.push("");
    lines.push(
      hasDescription(report.source)
        ? "Rule sheet (assumed fields marked *):"
        : "Rule sheet (from the author run's settings; no source to compare):",
    );
    // A core field marked n/a counts as assumed (C1 names it), so it is marked too.
    const assumedCore = report.checks.C1?.metrics?.assumedCore ?? [];
    for (const [field, entry] of Object.entries(report.ruleSheet)) {
      lines.push(
        `  ${entry.status === "assumed" || assumedCore.includes(field) ? "*" : " "} ${field}: ${entry.value}`,
      );
    }
  }
  lines.push("");
  lines.push("Not tested: " + report.notTested.map((n) => (n.id === "liquidity" ? `${n.name} (${n.reason})` : `${n.id} (${n.reason})`)).join("; "));
  lines.push(
    "Limits: one in-sample record, checks not adjusted for selecting this strategy among " +
      `${report.variantsTried ?? "an unknown number of"} variants; triage is not due diligence.`,
    "Thresholds: draft values, not calibrated on real strategies; a verdict close to a threshold says little.",
  );
  lines.push("", END_LINE);
  return lines.join("\n") + "\n";
}
/** C10 in words; a fall that is not likely enough to count is one to watch. */
export function trendText({ slopePerYear, endOfLine, p }) {
  const line = `The gain per trade ${slopePerYear < 0 ? "falls" : "does not fall"} (${slopePerYear.toFixed(2)} USD a year); the line ends at ${endOfLine.toFixed(2)} USD`;
  // One side of the two-sided p.
  return slopePerYear < 0 ? `${line}; a decline is ${p < 0.02 ? "over 99" : Math.floor(100 * (1 - p / 2))} % likely` : line;
}
// Neutral, names no other skill.
const END_LINE = "handover.json in the run folder contains all runs, the rule sheet and the check results for further analysis.";
function vendorText(v) {
  const stated = Object.entries(v ?? {}).filter(([, x]) => x.stated !== null);
  if (!stated.length) return "Vendor numbers: not stated by the source (report only).";
  const show = (k, x) => (k === "winRate" ? fmt(x, "share") : k === "netPl" ? fmt(x, "USD") : x ?? "not read");
  return "Vendor numbers: " + Object.entries(v).map(([k, x]) => `${k} ${x.stated === null ? "not stated" : `${show(k, x.stated)} stated`}, author run ${x.authorRun === null ? "not read" : show(k, x.authorRun)}`).join("; ") + " (report only, decides no check).";
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function readJson(path, reason) {
  try {
    const text = readFileSync(path, "utf8");
    return { text, json: JSON.parse(text) };
  } catch (error) {
    fail(reason, `${path}: ${error.message}`);
  }
}

// The run-folder files a follow-on analysis may read (names only; never a path).
const HANDOVER_FILES = /^(rule-sheet\.json|run-request\.json|plugin-result\.json|check-results\.json|summary\.md|strategy-as-built\.md|runs\.csv|[a-z0-9_]+\.settings\.json)$/;

/** Handover.json (schema lambo-handover/1) from the report and the run folder's plugin-result.json; no clock, no path. */
export function handover(report, pr, thresholds, files) {
  const outcome = (r) => (r.status === "not_run" ? "not run" : ["n/a", "skipped"].includes(r.status) ? "n/a" : r.outcome);
  const counted = ORDER.filter((id) => !report.checks[id].afterGate && !report.checks[id].afterStop);
  return {
    schemaVersion: "lambo-handover/1",
    skill: { name: "is-this-backtest-lambo-or-lada", version: report.versions.skill, thresholdsSha256: report.thresholdsSha256, tradeblocks: report.versions.tradeblocks ?? null },
    source: report.source,
    ruleSheet: report.ruleSheet,
    block: report.blockId,
    runs: Object.fromEntries(Object.entries(report.runs).map(([role, label]) => {
      const v = pr.runs[role];
      return [role, { label, captureId: report.captureIds[role], settingsFile: `${role}.settings.json`, savedBacktestId: v.saved_backtest_id ?? null, runId: v.run_id ?? null,
        rangeStart: report.range.from, rangeEnd: report.range.through, realistic: label === report.costBasis.checkedRun, slot: v.slot === true }];
    })),
    costs: { ...report.costs, example: report.costsSource !== "own" },
    // Logged, not counted after the failed gate or the C3 stop: never a reject the verdict does not count.
    checks: Object.fromEntries(ORDER.map((id) => { const r = report.checks[id];
      return [id, { metrics: r.metrics ?? null, threshold: rulesOf(id, thresholds.checks[id], report.authorIsNaive).rules, outcome: outcome(r), counted: counted.includes(id), ...(r.afterGate ? { after: "gate" } : r.afterStop ? { after: "C3 stop" } : {}) }]; })),
    verdict: { value: report.verdict, gateFailed: report.gateFailed, stoppedAt: report.stoppedAt, failing: counted.filter((id) => report.checks[id].outcome === "reject"),
      capping: counted.filter((id) => report.checks[id].outcome === "cap"), naiveHint: !!report.checks.C4.hint },
    deviations: {
      capReasons: counted.filter((id) => report.checks[id].outcome === "cap").map((id) => ({ id, reason: report.checks[id].reason ?? report.checks[id].unreliable ?? (report.checks[id].triggered ?? []).map((t) => t.metric).join(", ") })),
      assumedCoreFields: report.checks.C1.metrics?.assumedCore ?? [],
      notRun: report.notTested,
      c3FlaggedYears: (report.checks.C3.years ?? []).filter((y) => y.flagged),
      exitMix: report.exitMix,
      authorWithoutIntraMinute: report.authorWithoutIntraMinute,
      exampleCosts: report.costsSource !== "own",
    },
    vendorNumbers: report.vendorNumbers,
    returnBasis: report.returnBasis,
    notTested: report.notTested,
    files,
    createdAt: report.runAt,
  };
}

export function run(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!["--results", "--log", "--summary"].includes(key) || argv[i + 1] === undefined)
      fail("USAGE", "triage-verdict.mjs --results <file> [--log <jsonl>] [--summary <file>]");
    args[key.slice(2)] = argv[i + 1];
  }
  if (!args.results) fail("USAGE", "--results is required");
  const { text, json: thresholds } = readJson(THRESHOLDS, "BAD_THRESHOLDS");
  const { json: results } = readJson(args.results, "BAD_RESULTS");
  const folder = dirname(args.results);
  const inFolder = (name, reason) => readJson(join(folder, name), reason).json;
  const runRequest = inFolder("run-request.json", "BAD_RUN_REQUEST");
  const pluginResult = inFolder("plugin-result.json", "BAD_PLUGIN_RESULT");
  const report = evaluate(results, {
    runRequest,
    pluginResult,
    ruleSheet: inFolder("rule-sheet.json", "BAD_RULE_SHEET"),
  }, thresholds, { thresholdsSha256: createHash("sha256").update(text).digest("hex") });
  const text_ = summary(report, thresholds);
  if (args.summary) writeFileSync(args.summary, text_);
  // Every verdict writes handover.json next to the check results; the log line carries its sha256.
  const files = readdirSync(folder).filter((f) => HANDOVER_FILES.test(f)).sort();
  const bytes = JSON.stringify(handover(report, pluginResult, thresholds, files), null, 2) + "\n";
  writeFileSync(join(folder, "handover.json"), bytes);
  report.handoverSha256 = createHash("sha256").update(bytes).digest("hex");
  if (args.log) appendFileSync(args.log, logLine(report) + "\n");
  return { report, summary: text_ };
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const { report } = run(process.argv.slice(2));
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
