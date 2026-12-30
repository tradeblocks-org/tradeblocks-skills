#!/usr/bin/env node
// Overview of a finished triage for is-this-backtest-lambo-or-lada (step 8): the strategy, the verdict, key figures and
// the data of two pictures. Shows what TradeBlocks and the verdict script gave, computes no check and decides nothing.
//
//   node triage-overview.mjs --run-folder <dir>
//
// Reads handover.json, check-results.json, run-request.json, rule-sheet.json, names.json and the settings files; writes
// overview.md (also on stdout) and overview.json, which render_overview.py can draw. With stage2.json (triage-stage2.mjs)
// its three checks are added and the verdict is the one of both stages.

import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { THRESHOLDS, hasDescription } from "./triage-rule-sheet.mjs";
import { plain } from "./triage-run-request.mjs";
import { readStage2 } from "./triage-stage2.mjs";
import { NOT_ADVICE, inference, trendText } from "./triage-verdict.mjs";

const THRESHOLDS2 = JSON.parse(readFileSync(THRESHOLDS, "utf8")).stage2;
const usd = (v, digits = 0) => `${Number(v.toFixed(digits)) < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const pct = (v, digits = 0) => `${(100 * v).toFixed(digits)} %`;
const band = (x, digits = 0) => (typeof x.low === "number" && typeof x.high === "number" ? `[${usd(x.low, digits)}, ${usd(x.high, digits)}]` : "[too few trades]");
const each = (x) => `${usd(x.mean)} per trade ${band(x)}`;
const month = (d) => new Date(d).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
/** Text from a source, on one line and without Markdown. */
const oneLine = (s) => String(s).replace(/\s+/g, " ").replace(/[\\`*_[\]<>|#]/g, "\\$&").trim();

// ---------------------------------------------------------------------------
// The checks, one card each
// ---------------------------------------------------------------------------

/** What the naive version leaves out, in words, from the two settings. */
export function leftOut(p, n) {
  const on = (v) => v != null && v !== false && v !== "" && v !== "None" && v !== 0 && !(Array.isArray(v) && !v.length);
  const gone = Object.keys(p).filter((k) => on(p[k]) && !on(n[k]));
  const ends = (p.exitConditions ?? []).flatMap((g, i) => Object.keys(g).filter((k) => (on(g[k]) || (k === "exitAtDte" && g[k] === 0)) && !on(n.exitConditions?.[i]?.[k])));
  const known = [["entry filters", gone.some((k) => /^(entry|min|max|useOpeningRange)/.test(k) && !/Type$|^maxContracts|^maxDaily/.test(k))], ["skipped days", gone.includes("blackoutDays")], ["re-entry", gone.includes("reentryConditions")],
    ["profit target", ends.includes("maxProfit")], ["stop", ends.includes("maxLoss")], ["exit time", ends.some((k) => /^exit(Time|AtD|AtM)/.test(k))],
    ["other exit rules", ends.some((k) => /^(exitWhen|exitUnderlying|exitVix|legExitDeltas|useProfitActions|useTimeActions)/.test(k))]];
  return known.filter(([, yes]) => yes).map(([w]) => w).join(", ") || "additional rules";
}

const STATE = { pass: "passed", watch: "watch", cap: "caution", reject: "rejects", none: "not tested", na: "n/a", info: "for information" };

/** [{ id, title, question, result, limit, state, label, counted }] from handover.json, the trade inference and the run request. */
export function cards(h, stats, rr) {
  const alone = rr.flags.author_is_naive === true, per = stats.perTrade;
  const limit = (id, metric) => h.checks[id].threshold.find((r) => r.metric === metric).value;
  const text = {
    C1: ["Source", "Does the backtest match its description?", (m) => (m.assumedCoreFields ? `Not stated: ${m.assumedCore.join(", ")}` : "Every core rule is stated"), () => "every core rule stated"],
    C2: ["Sample", "Are there enough trades?", (m) => `${m.entries} trades in ${m.months} months${m.distinctContractCounts > 1 ? ", size changes" : ""}`, () => `at least ${limit("C2", "entries")} trades, ${limit("C2", "months")} months, one size`],
    C3: ["Trading days", "Does it trade the stated days and expiries?", (m) => [m.maxYearDteMismatchShare > 0 && `up to ${pct(m.maxYearDteMismatchShare, 1)} other expiry a year`, m.sparseTradeShare > 0 && `${pct(m.sparseTradeShare)} of trades in years without the stated DTE`,
      m.missingRuleDayShare === null ? "missing days not read" : `${pct(m.missingRuleDayShare, 1)} of possible days missing`].filter(Boolean).join("; "), () => `at most ${pct(limit("C3", "missingRuleDayShare"))} missing or other expiry`],
    C4: alone ? ["Gain", "Better than doing nothing?", (m) => each({ mean: m.point, low: m.ciLow, high: m.ciHigh }), () => "the whole interval above zero"]
      : ["Naive version", "Better than its naive version?", (m) => `${m.point < 0 ? "" : "+"}${usd(m.point, 2)} per day ${band({ low: m.ciLow, high: m.ciHigh }, 2)}`, () => "the whole interval above zero"],
    C5: ["Best days", "Does the gain hang on a few days?", (m) => { const { half, all } = stats.bestDays;
      return m.plWithoutBestHalf === null || m.bestDaysShare === null ? "Partly read" : m.plWithoutBestHalf <= 0 ? `Without the best ${half} days: ${usd(m.plWithoutBestHalf)}` : `Best ${all} days: ${pct(m.bestDaysShare)} of the gain`; },
      () => `best ${stats.bestDays?.all ?? 10} days at most ${pct(limit("C5", "bestDaysShare"))}, ${pct(limit("C5", "positiveYearShare"))} of years up`],
    C6: ["Stress", "Does it survive a crisis?", (m) => (!m.stressPeriodsInRecord ? "No stress window in the record" : !m.worstStressLossInAvgMonths ? `No loss in ${m.stressPeriodsInRecord} stress windows`
      : m.worstStressLossInAvgMonths === 99 ? "The average month is not positive" : `The worst window costs ${m.worstStressLossInAvgMonths.toFixed(1)} average months`), () => `at most ${limit("C6", "worstStressLossInAvgMonths")} average months`],
    C7: ["Costs", "Does it survive twice the slippage?", (m) => `${m.cost2xPl > 0 && m.cost2xKeepShare > 0 ? `${pct(m.cost2xKeepShare)} of the gain left: ` : ""}${per.cost_2x ? each(per.cost_2x) : usd(m.cost2xPl)}`, () => `at least ${pct(limit("C7", "cost2xKeepShare"))} left`],
    C8: ["Start date", "Does a later start work too?", (m) => { const low = m.starts.reduce((a, b) => (b.netPl < a.netPl ? b : a)), last = stats.latestStart;
      return `${last ? `From ${month(rr.c8Starts.at(-1))}: ${each(last)}` : `Weakest start ${month(low.startDate)}: ${usd(low.netPl)}`}${last && low.startDate !== rr.c8Starts.at(-1) && low.netPl <= 0 ? `; from ${month(low.startDate)}: ${usd(low.netPl)}` : ""}`; }, () => "every later start gains, the last one not much less"],
    C9: ["Stop", "Does it hang on the exact stop?", (m) => (per.stop_tight && per.stop_wide ? `Tighter ${usd(per.stop_tight.mean)} ${band(per.stop_tight)}, wider ${usd(per.stop_wide.mean)} ${band(per.stop_wide)}` : `Tighter ${usd(m.stopTightPl)}, wider ${usd(m.stopWidePl)}`),
      () => `at least ${pct(limit("C9", "stopTightKeepShare"))} of the gain left; values per trade`],
    C10: ["Trend", "Does the gain shrink over the years?", (m) => `${m.slopePerYear < 0 ? "" : "+"}${usd(m.slopePerYear)} per trade a year, now ${usd(m.endOfLine)}; ${m.slopePerYear < 0 ? trendText(m).split("; ").at(-1) : "no decline"}`,
      () => `caution from ${pct(1 - limit("C10", "declineP") / 2)}, rejects from ${pct(1 - limit("C10", "goneP") / 2, 1)} with no gain left`],
  };
  const labelled = (c) => ({ ...c, label: STATE[c.state] });
  return Object.entries(text).map(([id, [title, question, result, border]]) => {
    const c = h.checks[id], why = h.notTested.find((n) => n.id === id)?.reason;
    if (!c.metrics) return labelled({ id, title, question, result: id === "C9" && c.outcome === "n/a" ? "The strategy has no stop" : `Not tested: ${why ?? "see the summary"}`, limit: null, state: id === "C9" && c.outcome === "n/a" ? "na" : "none", counted: c.counted });
    const state = id === "C10" && c.outcome === "pass" && c.metrics.slopePerYear < 0 ? "watch" : c.outcome;
    return labelled({ id, title, question, result: result(c.metrics), limit: border(), state, counted: c.counted });
  });
}

const limit2 = (id, metric) => THRESHOLDS2.checks[id].rules.find((r) => r.metric === metric).value;
/** The cards of the second stage, in the form of cards(). */
export function cards2(s) {
  const luck = (p) => (p > 0.99 ? "over 99 %" : p < 0.01 ? "under 1 %" : pct(p));
  const text = {
    C11: ["Fills", "Do the fills match real option quotes?", (m) => `${m.checked}${m.tradesInRecord ? ` of ${m.tradesInRecord}` : ""} trades checked: ${m.outsideTrades} outside the quotes, ${m.badQuoteTrades} at a bad quote${m.badQuoteTrades && m.badQuotePlShare !== null ? ` (${pct(m.badQuotePlShare)} of the gain)` : ""}`,
      () => `at most ${pct(limit2("C11", "outsideShare"))} outside; bad quotes under ${pct(limit2("C11", "badQuotePlShare"))} of the gain`],
    C12: ["Market direction", "Is there a gain without the market's direction?", (m) => `${m.alphaPerDay < 0 ? "" : "+"}${usd(m.alphaPerDay, 2)} per day ${band({ low: m.alphaLow, high: m.alphaHigh }, 2)}, ${month(m.from)} to ${month(m.through)}`, () => "the whole interval above zero"],
    C13: ["Luck", "More than luck in choosing the settings?", (m) => [m.luckP !== null && `Luck alone looks this good in ${luck(m.luckP)} of cases (${m.trials} tries${m.authorTrialsAssumed ? " assumed" : ""})`, m.losingNeighbourShare !== null && `${m.losingNeighbours} of ${m.neighbours} neighbours lose`].filter(Boolean).join("; "),
      () => `luck alone in under ${pct(limit2("C13", "luckP"))} of cases; rejects when most neighbour settings lose money`],
  };
  const { risk, weekdays } = s.shown, day = (d) => `${d.day.slice(0, 3)} ${d.trades ? usd(d.netPl) : "no trades"}`;
  // Shown for information: no limit, no part in the verdict.
  const shown = (title, question, x, result) => (x ? [{ id: "Info", title, question, result: x.status === "run" ? result(x.metrics) : `Not tested: ${x.reason}`, limit: null, state: x.status === "run" ? "info" : "none", counted: true, label: STATE[x.status === "run" ? "info" : "none"] }] : []);
  return [...Object.entries(text).map(([id, [title, question, result, border]]) => {
    // Neighbours that gain prove little, so without the luck part C13 is not passed.
    const c = s.checks[id], half = id === "C13" && c.metrics?.luckP === null && c.outcome === "pass", state = c.status === "not_run" || half ? "none" : c.outcome;
    return { id, title, question, result: state === "none" ? `Not tested: ${c.reason}${half ? `; ${result(c.metrics)}` : ""}` : result(c.metrics), limit: state === "none" ? null : border(), state, counted: true, label: STATE[state] };
  }), ...shown("Risk", "How deep did it fall, beside its naive version?", risk, (m) => `Largest drawdown ${usd(m.drawdown)}${m.naiveDrawdown === null ? "" : `, naive version ${usd(m.naiveDrawdown)}`}`),
  ...shown("Weekdays", "What did the weekdays make that the author leaves out?", weekdays, (m) => `Traded: ${m.days.filter((d) => d.chosen).map(day).join(", ")}. Left out: ${m.days.filter((d) => !d.chosen).map(day).join(", ")}`)];
}

// ---------------------------------------------------------------------------
// Data of the two pictures (drawn by the client or by render_overview.py)
// ---------------------------------------------------------------------------

/** { years, series: [{ name, netPl }] } per closing year, from the get_statistics yearlyNetPl rows; null when they were not read. */
function yearsData(yearly, checked) {
  const rows = [["Strategy", yearly?.[checked]], ["Naive version", yearly?.naive]].filter(([, r]) => Array.isArray(r) && r.length);
  if (!rows.length || rows[0][0] !== "Strategy") return null;
  const all = rows.flatMap(([, r]) => r.map((x) => x.year)), years = [];
  for (let y = Math.min(...all); y <= Math.max(...all); y++) years.push(y);
  return { years, series: rows.map(([name, r]) => ({ name, netPl: years.map((y) => r.find((x) => x.year === y)?.netPl ?? 0) })) };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

// A unit without the exit it belongs to says nothing.
const extras = (list) => list.filter((e) => !e.startsWith("exitWhenTestedType") || list.some((x) => /^exitWhen(Put|Call)Tested /.test(x)));
/** The strategy as a list, one line per question; fields the source does not state are marked. */
function strategyList(p, base, naive, sheet, rr) {
  const x = plain(p), described = hasDescription(sheet.source);
  const mark = (...ks) => (described && ks.some((k) => sheet.rule_sheet?.[k]?.status === "assumed") ? " *(assumed)*" : "");
  const b = plain(base), costs = (y) => `${y.fees}; ${y.slippage}`.replace(/^O/, "o").replace("; Entry", "; entry");
  const rows = [["Period", `${p.rangeStart} to ${p.rangeEnd}${mark("date_range")}`], ["Entry", `${x.days}, ${x.times} ET${mark("entry_time", "days_traded")}`], ["DTE", `${x.dte}${mark("dte")}`], ["Legs", x.legs.join("; ") + mark("legs", "structure")],
    ...(x.filters === "none" ? [] : [["Entry filters", x.filters + mark("entry_filters")]]), ...(x.reentry === "none" ? [] : [["Re-entry", x.reentry + mark("reentry")]]),
    ["Exit", (x.exits.map((g) => `${x.exits.length > 1 ? `${g.head}: ` : ""}${[g.profit, g.stop, g.time, ...extras(g.extra)].join("; ")}`).join(" / ") || "none, held to expiry") + mark("stop", "exit")],
    ["Size", `${x.contracts}; starting funds $${p.startingFunds.toLocaleString("en-US")}${rr.returnBasis.startingFundsAssumed ? " *(assumed)*" : ""}`],
    ["Author's costs", costs(x) + mark("fills")], ...(costs(b) === costs(x) ? [] : [["Costs in the checks", costs(b)]]),
    ["Naive version", naive ? `same entry without ${leftOut(p, naive)}; held to expiry` : "none: the strategy already is its own naive version"]];
  return rows.map(([k, v]) => `- **${k}:** ${v}`).join("\n");
}

function reason({ verdict: v, checks }, alone, s) {
  if (s?.failing.length) return `rejected by ${s.failing.join(", ")}`;
  if (s?.capping.length) return `caution or not run: ${[...v.capping, ...s.capping].join(", ")}`;
  if (v.stoppedAt === "C3") return "the backtest does not trade the stated rules (C3)";
  if (v.gateFailed) return alone ? "no gain left after costs (C4)" : "it does not beat its naive version (C4)";
  if (v.failing.length) return `rejected by ${v.failing.join(", ")}`;
  if (v.capping.length) return `caution or not run: ${v.capping.join(", ")}`;
  return v.value === "continue" ? "no check objects" : `not everything could be checked (${Object.keys(checks).length} checks)`;
}

export function main(argv) {
  if (argv.length !== 2 || argv[0] !== "--run-folder") throw new Error("USAGE: triage-overview.mjs --run-folder <dir>");
  const path = (n) => join(argv[1], n);
  const load = (n, optional = false) => { if (optional && !existsSync(path(n))) return null; try { return JSON.parse(readFileSync(path(n), "utf8")); } catch (error) { throw new Error(`NOT_READY: ${n}: ${error.message}; run triage-verdict.mjs first`); } };
  const [h, cr, rr, sheet, names] = [load("handover.json"), load("check-results.json"), load("run-request.json"), load("rule-sheet.json"), load("names.json", true) ?? {}];
  const checked = Object.keys(h.runs).find((role) => h.runs[role].realistic), stats = inference(cr, checked);
  const author = load("author.settings.json"), base = load(`${checked}.settings.json`), alone = rr.flags.author_is_naive === true, naive = alone ? null : load("naive.settings.json", true);
  const name = String(h.source?.ref ?? "Strategy").replace(/\s+/g, " ").trim();
  const s = readStage2(argv[1]), v = h.verdict, value = s?.verdict ?? v.value, total = (role) => (typeof cr.netPl?.[role] === "number" ? usd(cr.netPl[role]) : null);
  const picture = { schemaVersion: "lambo-overview/1", name, verdict: value, stoppedAt: v.stoppedAt ?? (v.gateFailed ? "C4" : null),
    basis: `${rr.range.from} to ${rr.range.through}, ${checked === "author" ? "the author's costs" : `${rr.costsExample ? "example" : "own"} costs`}, gains after costs.`, notAdvice: "Not advice.",
    checks: [...cards(h, stats, rr), ...(s ? cards2(s) : [])], netPlPerYear: yearsData(cr.yearlyNetPl, checked) };
  writeFileSync(path("overview.json"), JSON.stringify(picture, null, 2) + "\n");
  const k = cr.keyFigures, part = (x) => (x ? `${each({ mean: x.meanPerEntry, ...x.ci })} from ${x.entries} trades` : "no trades");
  const text = [`**${oneLine(name)}** (${author.underlying})`, strategyList(author, base, naive, sheet, rr), `**Verdict: ${value}**, ${reason(h, alone, s)}.${s ? ` Both stages; stage 1 alone: ${v.value}.` : ""}`,
    `**Net P&L after costs:** ${total(checked) ?? "not read"}${naive && total("naive") ? `; naive version ${total("naive")}` : ""}.`,
    ...(k ? [`**Key figures (per logged trade):** ${pct(k.winRate)} winners${k.avgLoss < 0 ? `; the average winner is ${(k.avgWin / -k.avgLoss).toFixed(2)} times the average loser` : ""}; largest drawdown ${k.maxDrawdown.toFixed(1)} % of the account, on closed trades.`] : []),
    ...(names.published ? [`**Since publication (${names.published}):** ${part(cr.sincePublication?.since)}; before: ${part(cr.sincePublication?.before)}. Only the time since then could not influence the choice of the rules.`] : []),
    ...(v.naiveHint ? ["**Note:** the naive version did no worse and made money. That does not make it a tested strategy: it can be triaged on its own."] : []),
    ...(names.naiveOf ? [`**Note:** this version was picked after it did better in another triage (${oneLine(names.naiveOf)}), so its result is likely too good.`] : []),
    ...(s ? [`**Not tested:** ${[...h.notTested, ...s.notTested].map((n) => `${n.id === "liquidity" ? "" : `${n.id} `}${n.name} (${oneLine(n.reason)})`).join("; ")}.`] : []),
    NOT_ADVICE].join("\n\n") + "\n";
  writeFileSync(path("overview.md"), text);
  return text;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
