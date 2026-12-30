#!/usr/bin/env node
// Second stage of is-this-backtest-lambo-or-lada, only after "continue" or "unclear": C11 fills against the option
// quotes, C12 the gain without the market's direction, C13 more than luck in choosing the settings.
//
//   node triage-stage2.mjs plan    --run-folder <dir>
//   node triage-stage2.mjs verdict --run-folder <dir> [--log <jsonl>]
//
// plan writes stage2-request.json: the finished tool arguments and at most two one-setting sweeps. verdict reads
// stage2-results.json (the tools' answers) and writes stage2.json: the three checks and the verdict of both stages, plus
// two displays that decide nothing: the largest drawdown beside the naive version's, and the weekdays left out.
// No statistic is computed here beyond shares and 1 - PSR^N; handover.json of stage 1 is never changed.

import { appendFileSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { THRESHOLDS, fail } from "./triage-rule-sheet.mjs";

const S = JSON.parse(readFileSync(THRESHOLDS, "utf8")).stage2;
const OPS = { ">": (a, b) => a > b, ">=": (a, b) => a >= b, "<=": (a, b) => a <= b };
const num = Number.isFinite;
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const months = (from, through) => (Date.parse(through) - Date.parse(from)) / 864e5 / 30.4375;
const uniq = (list) => [...new Set(list)];

// ---------------------------------------------------------------------------
// plan
// ---------------------------------------------------------------------------

const minutes = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(t ?? ""); return m ? 60 * m[1] + +m[2] : NaN; };
/** The value a sweep path has in the settings; a time in minutes since midnight. */
export function valueAt(settings, path) {
  const v = path.split(".").reduce((o, k) => o?.[k], settings);
  return /Time$/.test(path) ? minutes(v) : v;
}

const SMA = [2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 50, 100, 200];

/** The settings whose neighbours are tested, in fixed order, the author's value in the middle. The stop has C9. */
export function sweeps(p) {
  const k = S.sweeps.steps, out = [], skipped = [], legs = p.legs ?? [];
  const add = (name, path, step, low, high, why) => {
    const v = valueAt(p, path);
    if (!num(v) || why) return skipped.push({ setting: name, reason: why ?? "not set" });
    let start = v, end = v;
    for (let i = 0; i < k && start - step >= low; i++) start -= step;
    for (let i = 0; i < k && end + step <= high; i++) end += step;
    if (start === v || end === v) return skipped.push({ setting: name, reason: `no step of ${step} to both sides of ${v}` });
    out.push({ setting: name, dimension: { parameterPath: path, start, step, end }, values: Array.from({ length: Math.round((end - start) / step) + 1 }, (_, i) => start + i * step) });
  };
  const dte = legs.map((l) => l.daysToExpiration), near = Math.min(...dte), front = dte.indexOf(near), back = Math.min(...dte.filter((d) => d > near));
  add("days to expiration", `legs.${front}.daysToExpiration`, Math.max(1, Math.round(near / 10)), 1, back - 1, dte.filter((d) => d === near).length > 1 ? "several legs share the expiry; one sweep moves only one of them" : near < 3 ? "under 3 days" : null);
  const short = legs.findIndex((l) => l.buySell === "Sell" && l.metricType === "Delta");
  add("delta of the short leg", `legs.${short}.delta`, Math.max(1, Math.round(Math.abs(valueAt(p, `legs.${short}.delta`) ?? 0) / 10)), 1, 99,
    short < 0 ? "no short leg is chosen by delta" : legs.some((l, i) => i !== short && l.type === legs[short].type && !(l.metricType === "ChildLeg" && l.childMetricType === "ParentOffset")) ? "the bought leg does not move with the short leg" : null);
  // The opening range and the moving average choose the days, so they are settings luck can hide in.
  const orb = p.useOpeningRangeBreakout ? minutes(p.openingRangeBreakoutEndTime) : NaN;
  add("end of the opening range", "openingRangeBreakoutEndTime", Math.max(5, 5 * Math.round((orb - 570) / 20)), 575, minutes(p.useFloatingEntryTime ? p.maxEntryTime : p.entryTime) - 1, p.useOpeningRangeBreakout ? null : "no opening range breakout");
  const at = p.entrySmaCondition && p.entrySmaCondition !== "CompareSma" ? SMA.indexOf(p.entrySmaLength) : -1;
  if (at < 1 || at === SMA.length - 1) skipped.push({ setting: "length of the moving average", reason: at < 0 ? "no single moving average" : "no shorter and longer one" });
  // Option Omega sweeps a fixed list of lengths without a step.
  else {
    const values = SMA.slice(Math.max(0, at - k), at + k + 1);
    out.push({ setting: "length of the moving average", dimension: { parameterPath: "entrySmaLength", start: values[0], end: values.at(-1) }, values });
  }
  const x = p.exitConditions?.[0], target = x?.maxProfit;
  add("profit target", "exitConditions.0.maxProfit", target >= 25 ? 5 : Math.max(1, Math.round(target / 5)), 1, p.isEntryPremiumDebit === true ? Infinity : 100, !(target > 0) ? "no profit target" : p.exitConditions.length > 1 ? "several exit groups" : x.profitType !== "Percentage" ? "not in percent" : null);
  // An entry before the opening range ends never trades.
  add("entry time", "entryTime", 15, Math.max(572, num(orb) ? orb + 1 : 0), 959, p.useFloatingEntryTime ? "an entry window, no fixed time" : p.additionalEntryTimes?.length ? "several entry times" : null);
  return { sweeps: out.slice(0, S.sweeps.max), skipped: [...skipped, ...out.slice(S.sweeps.max).map((s) => ({ setting: s.setting, reason: `at most ${S.sweeps.max} sweeps` }))] };
}

const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
/** The weekdays the author trades when he leaves some out, else null (every day, a monthly rule or single dates). */
export function chosenDays(p) {
  const days = WEEK.filter((d) => (p.weeklyEntries ?? []).includes(d));
  return days.length && days.length < WEEK.length ? days : null;
}

function load(folder) {
  const read = (n) => { try { return JSON.parse(readFileSync(join(folder, n), "utf8")); } catch (error) { fail("NOT_READY", `${n}: ${error.message}; finish steps 1-7 first`); } };
  const h = read("handover.json"), rr = read("run-request.json"), cr = read("check-results.json");
  if (h.verdict.value === "reject") fail("NO_STAGE2", "stage 1 rejected the strategy; the second stage is only for continue or unclear");
  if (h.verdict.stoppedAt) fail("NO_STAGE2", `stage 1 stopped at ${h.verdict.stoppedAt}: the backtest does not trade the stated rules; fix them and run stage 1 again`);
  const role = Object.keys(h.runs).find((r) => h.runs[r].realistic);
  if (!role) fail("NO_STAGE2", "stage 1 has no realistic run (the author's settings on your own costs)");
  return { h, rr, cr, role, alone: rr.flags.author_is_naive === true, settings: read(`${role}.settings.json`), netPl: cr.netPl?.[role], read };
}

export function plan(folder) {
  const { h, rr, role, alone, settings } = load(folder), r = h.runs[role], n = h.runs.naive;
  const strategy = r.label, coverage = rr.range, capitalBasis = { mode: "fixed", amount: rr.returnBasis?.startingFunds };
  const { minCheckedShare: _, minChecked: __, ...audit } = S.fillAudit;
  const base = { blockId: "<realistic block>", strategy, capitalBasis, coverage };
  // The realistic run on every weekday: one more backtest, only when the author picked weekdays.
  const days = chosenDays(settings), allDays = { label: `${strategy} all-days`, settingsFile: "all_days.settings.json" };
  rmSync(join(folder, allDays.settingsFile), { force: true });
  if (days) writeFileSync(join(folder, allDays.settingsFile), JSON.stringify({ ...settings, weeklyEntries: WEEK }, null, 2) + "\n");
  const request = {
    schemaVersion: "lambo-stage2-request/1", handoverSha256: sha256(join(folder, "handover.json")),
    blocks: { realistic: { role, label: strategy, captureId: r.captureId, savedBacktestId: r.savedBacktestId }, ...(alone || !n ? {} : { naive: { role: "naive", label: n.label, captureId: n.captureId, savedBacktestId: n.savedBacktestId } }) },
    calls: {
      audit_fills: { blockId: "<realistic block>", strategy, underlying: settings.underlying, ...audit },
      get_benchmark_alpha: { ...base, benchmark: { ticker: settings.underlying }, riskFree: "DTB3", hac: {} },
      get_sharpe_inference: !alone && !n ? { notRun: "no naive run" } : { ...base, trials: [1], grid: "xnys", ...(alone ? {} : { baseline: { blockId: "<naive block>", strategy: n?.label ?? null } }) },
    },
    drawdowns: { tool: "drawdown_attribution", realistic: { blockId: h.block, strategy }, ...(alone || !n ? {} : { naive: { blockId: h.block, strategy: n.label } }) },
    weekdays: days ? { chosen: days, ...allDays, sql: `SELECT isodow(date_opened) AS weekday, COUNT(*) AS trades, SUM(pl) AS "netPl" FROM trades.trade_data WHERE block_id = '<all-days block>' AND strategy = '${allDays.label.replaceAll("'", "''")}' GROUP BY 1 ORDER BY 1` } : null,
    optimizations: { settingsFile: `${role}.settings.json`, savedBacktestId: r.savedBacktestId, ...sweeps(settings) },
  };
  writeFileSync(join(folder, "stage2-request.json"), JSON.stringify(request, null, 2) + "\n");
  return request;
}

// ---------------------------------------------------------------------------
// verdict
// ---------------------------------------------------------------------------

const bad = (what) => fail("BAD_RESULTS", what);
const untested = (reason) => ({ status: "not_run", outcome: "pass", reason });

/** Applies a check's rules; a metric that is null decides nothing. */
function judged(id, metrics, extra = {}) {
  const triggered = S.checks[id].rules.filter((r) => num(metrics[r.metric]) && OPS[r.op](metrics[r.metric], r.value));
  return { status: "run", outcome: triggered.some((r) => r.outcome === "reject") ? "reject" : triggered.length ? "cap" : "pass", metrics, triggered: triggered.map((r) => r.metric), ...extra };
}

/** The reason an answer is missing, or null when it is there. */
const missing = (x, tool) => (x == null ? `${tool} not read` : typeof x.notRun === "string" ? x.notRun : null);

function fills(a, { label, netPl }) {
  const why = missing(a, "audit_fills");
  if (why) return untested(why);
  if (!same(a.strategy, label)) bad(`fillAudit is of ${JSON.stringify(a.strategy)}, not of the realistic run ${JSON.stringify(label)}`);
  const c = a.counts ?? {};
  if (!["sampled", "quoted", "outsideQuotes", "artifacts"].every((k) => num(c[k]))) bad("fillAudit is the audit_fills answer with its counts");
  // counts.outsideQuotes counts fills (each leg's entry and the exit), counts.artifacts trades.
  const sample = Array.isArray(a.sample) ? a.sample : [], flagged = sample.filter((t) => t.artifacts?.length);
  const outside = (t) => (t.findings ?? []).filter((f) => f.outsideQuotes === true).length;
  if (flagged.length !== c.artifacts || sample.reduce((n, t) => n + outside(t), 0) !== c.outsideQuotes)
    bad(`fillAudit.sample does not hold the ${c.artifacts} trades with an artifact and the ${c.outsideQuotes} fills outside the quotes of its counts: save each of those trades as answered`);
  if (!c.quoted) return untested(a.notRunReason ?? "no sampled trade could be compared (held to expiry, or no quotes)");
  if (c.quoted < S.fillAudit.minChecked || c.quoted / c.sampled < S.fillAudit.minCheckedShare) return untested(`only ${c.quoted} of ${c.sampled} trades could be compared (held to expiry, or no quotes)`);
  const gross = flagged.reduce((s, t) => s + Math.abs(t.pl), 0);
  const metrics = { checked: c.quoted, sampled: c.sampled, checkedShare: c.quoted / c.sampled, outsideTrades: sample.filter(outside).length, outsideShare: sample.filter(outside).length / c.quoted, badQuoteTrades: flagged.length, badQuotePlShare: netPl > 0 ? gross / netPl : null, tradesInRecord: a.tradesInRecord ?? null, tradesInQuoteRange: a.tradesInQuoteRange ?? null };
  return judged("C11", metrics, { flagged: flagged.map(({ dateOpened, timeOpened, dateClosed, pl }) => ({ dateOpened, timeOpened, dateClosed, pl })) });
}

/** Both daily-log tools: the run itself, marked daily equity, the fixed capital of stage 1. */
function sameSeries(a, what, { label, funds }) {
  if (!same(a.strategy, label)) bad(`${what} is of ${JSON.stringify(a.strategy)}, not of the realistic run ${JSON.stringify(label)}`);
  if (a.seriesSource !== "dailyLog") bad(`${what} does not rest on the daily log (seriesSource ${JSON.stringify(a.seriesSource)})`);
  if (a.capitalBasis?.mode !== "fixed" || a.capitalBasis.amount !== funds) bad(`${what} is on capital ${JSON.stringify(a.capitalBasis)}, stage 1 on fixed ${funds}`);
}

function direction(a, ctx) {
  const why = missing(a, "get_benchmark_alpha");
  if (why) return untested(why);
  sameSeries(a, "alpha", ctx);
  if (!same(a.benchmark?.ticker, ctx.underlying)) bad(`alpha is against ${JSON.stringify(a.benchmark?.ticker)}, the strategy trades ${ctx.underlying}`);
  const { from, through } = a.window ?? {};
  if (!from || !through || from < ctx.range.from || through > ctx.range.through) bad(`alpha's window ${from} to ${through} is not inside the record ${ctx.range.from} to ${ctx.range.through}`);
  if (![a.alphaUsdPerDay, a.alpha?.se].every(num)) bad("alpha is the get_benchmark_alpha answer unchanged (alphaUsdPerDay, alpha.se)");
  if (months(from, through) < S.minAlphaMonths) return untested(`daily bars of ${ctx.underlying} for only ${Math.floor(months(from, through))} months of the record, ${S.minAlphaMonths} needed`);
  const half = 1.959964 * a.alpha.se * ctx.funds;
  return judged("C12", { alphaPerDay: a.alphaUsdPerDay, alphaLow: a.alphaUsdPerDay - half, alphaHigh: a.alphaUsdPerDay + half, beta: a.beta?.estimate ?? null, p: a.alpha.p ?? null, from, through });
}

/** One sweep as planned: its cells in order, the author's cell, and the neighbours up to two steps away. */
function sweep(o, { settings, netPl, planned }) {
  const id = o.optimizationId, path = o.dimensions?.[0]?.parameterPath;
  if (o.dimensions?.length !== 1 || !Array.isArray(o.cells) || o.cells.length !== o.totalCount) bad(`optimization ${id}: save the whole get_optimization_results answer of a sweep of one setting (every cell)`);
  const cells = o.cells.map((c) => ({ value: c.coordinate?.[0]?.value, profit: num(c.profit) && c.numberOfTrades !== 0 ? c.profit : null })).sort((a, b) => a.value - b.value);
  const want = planned.find((p) => p.dimension.parameterPath === path)?.values;
  if (!want || JSON.stringify(cells.map((c) => c.value)) !== JSON.stringify(want)) bad(`optimization ${id} sweeps ${path} over ${cells.map((c) => c.value).join(", ")}, the plan ${want ? `over ${want.join(", ")}` : "does not"}: run the sweep as planned`);
  const own = valueAt(settings, path), at = cells.findIndex((c) => c.value === own);
  if (at < 0) bad(`optimization ${id}: the author's ${path} ${own} is not one of its cells`);
  const label = o.dimensions[0].label ?? path;
  // The author's cell is the realistic run itself; another gain means another base backtest.
  if (cells[at].profit === null || Math.abs(cells[at].profit - netPl) > Math.max(1, 0.01 * Math.abs(netPl)))
    bad(`optimization ${id}: its cell at the author's ${label} ${own} makes ${cells[at].profit}, the realistic run ${netPl}: it was run from another backtest`);
  const near = cells.filter((c, i) => i !== at && Math.abs(i - at) <= S.sweeps.steps && c.profit !== null);
  return { optimizationId: id, path, label, own, cells, near };
}

function luck(res, ctx) {
  const s = res.sharpe, why = missing(s, "get_sharpe_inference"), given = Array.isArray(res.sweeps) ? res.sweeps : [], list = given.filter((o) => !o.notRun);
  if (res.authorTrials !== null && !(Number.isInteger(res.authorTrials) && res.authorTrials > 0)) bad("authorTrials is the number of variants the author says he tried, null when unknown");
  if (!why) {
    sameSeries(s, "sharpe", ctx);
    if (ctx.alone ? s.baselineStrategy != null : !same(s.baselineStrategy, ctx.naive)) bad(`sharpe is over ${JSON.stringify(s.baselineStrategy ?? null)}, ${ctx.alone ? "the strategy is its own naive version: no baseline" : `the naive run is ${JSON.stringify(ctx.naive)}`}`);
    if (s.window?.from !== ctx.range.from || s.window?.through !== ctx.range.through) bad(`sharpe covers ${s.window?.from} to ${s.window?.through}, the record is ${ctx.range.from} to ${ctx.range.through}`);
    if (!(s.psr >= 0 && s.psr <= 1)) bad("sharpe is the get_sharpe_inference answer unchanged (psr)");
  }
  const done = list.map((o) => sweep(o, ctx));
  if (uniq(done.map((d) => d.path)).length !== done.length) bad("two sweeps of the same setting: save one");
  const near = done.flatMap((d) => d.near), enough = near.length >= S.sweeps.minNeighbours;
  const left = ctx.planned.filter((p) => !done.some((d) => d.path === p.dimension.parameterPath)).map((p) => p.setting);
  const reason = res.sweepsNotRun ?? res.sweeps?.notRun ?? given.find((o) => o.notRun)?.notRun ?? "not run";
  const gap = !ctx.planned.length ? "no setting could be varied" : left.length ? `${left.join(", ")} not varied: ${reason}` : !enough ? `only ${near.length} neighbour settings traded` : null;
  if (why && !enough) return untested([why, gap].join("; "));
  // The author did not choose from our sweeps, so their cells are no tries of his.
  const assumed = res.authorTrials === null, trials = assumed ? S.defaultAuthorTrials : res.authorTrials;
  const losing = near.filter((c) => c.profit < 0).length;
  const metrics = { luckP: why ? null : 1 - s.psr ** trials, trials, authorTrialsAssumed: assumed, neighbours: near.length, losingNeighbours: losing, losingNeighbourShare: enough ? losing / near.length : null };
  const parts = [why && `luck: ${why}`, gap].filter(Boolean);
  return judged("C13", metrics, { sweeps: done.map(({ path, label, own, cells: c }) => ({ path, label, own, cells: c })), ...(parts.length ? { status: "partial", reason: parts.join("; ") } : {}) });
}

/** Largest drawdown in dollars (closed trades) beside the naive version's: shown, decides nothing. */
function risk(d, { alone, label, naive }) {
  const why = missing(d, "drawdown_attribution");
  if (why) return { status: "not_run", reason: why };
  // drawdownPeriod is null when the equity never fell. A display never stops the verdict: an odd answer is not tested.
  const usd = (a, of) => (!a || !same(a.filters?.strategy, of) ? null : a.drawdownPeriod === null ? 0 : a.drawdownPeriod?.maxDrawdown ?? null);
  const drawdown = usd(d.realistic, label);
  return drawdown === null ? { status: "not_run", reason: "no drawdown_attribution answer for the realistic run" } : { status: "run", metrics: { drawdown, naiveDrawdown: alone ? null : usd(d.naive, naive) } };
}

/** The gain per weekday of the run on every weekday: shown, decides nothing. */
function weekdays(rows, { settings, netPl }) {
  const chosen = chosenDays(settings);
  if (!chosen) return null;
  const why = missing(rows, "the run on every weekday");
  if (why) return { status: "not_run", reason: why };
  if (!Array.isArray(rows) || !rows.length || !rows.every((r) => WEEK[r.weekday - 1] && num(r.trades) && num(r.netPl))) return { status: "not_run", reason: "no rows of the run on every weekday" };
  const days = WEEK.map((day, i) => { const r = rows.find((x) => x.weekday === i + 1); return { day, chosen: chosen.includes(day), trades: r?.trades ?? 0, netPl: r?.netPl ?? 0 }; });
  const own = days.filter((d) => d.chosen).reduce((s, d) => s + d.netPl, 0);
  // Other days can change the author's own trades (size by account, a cap on open trades); then the days do not compare.
  if (Math.abs(own - netPl) > Math.max(1, 0.01 * Math.abs(netPl))) return { status: "not_run", reason: "with every weekday the author's own days trade differently" };
  return { status: "run", metrics: { days } };
}

export function evaluate2(res, { h, rr, role, alone, settings, netPl, planned }) {
  const ctx = { planned, label: h.runs[role].label, naive: h.runs.naive?.label, netPl, alone, settings, underlying: settings.underlying, range: rr.range, funds: rr.returnBasis?.startingFunds };
  const checks = { C11: fills(res.fillAudit, ctx), C12: direction(res.alpha, ctx), C13: luck(res, ctx) };
  for (const id of Object.keys(checks)) checks[id] = { name: S.checks[id].name, ...checks[id] };
  const by = (o) => Object.keys(checks).filter((id) => checks[id].outcome === o), failing = by("reject"), capping = by("cap");
  return {
    checks, shown: { risk: risk(res.drawdowns, ctx), weekdays: weekdays(res.weekdays, ctx) }, failing, capping, stage1: h.verdict.value,
    verdict: failing.length ? "reject" : capping.length || h.verdict.value === "unclear" ? "unclear" : "continue",
    notTested: Object.entries(checks).filter(([, c]) => c.reason).map(([id, c]) => ({ id, name: c.name, status: c.status, reason: c.reason })),
  };
}

export function verdict(folder, log) {
  const ctx = load(folder), sha = sha256(join(folder, "handover.json"));
  const request = ctx.read("stage2-request.json");
  if (request.handoverSha256 !== sha) fail("NOT_READY", "stage 1 ran again after the plan: run triage-stage2.mjs plan again");
  const report = { schemaVersion: "lambo-stage2/1", handoverSha256: sha, skillVersion: ctx.h.skill.version, thresholdsSha256: sha256(THRESHOLDS), ...evaluate2(ctx.read("stage2-results.json"), { ...ctx, planned: request.optimizations.sweeps }) };
  writeFileSync(join(folder, "stage2.json"), JSON.stringify(report, null, 2) + "\n");
  if (log) appendFileSync(log, JSON.stringify({ stage: 2, source: ctx.h.source?.ref ?? null, block: ctx.h.block, ...report }) + "\n");
  return report;
}

/** stage2.json of a run folder, null without a second stage; one of an older stage 1 is refused. */
export function readStage2(folder) {
  const path = join(folder, "stage2.json");
  if (!existsSync(path)) return null;
  const s = JSON.parse(readFileSync(path, "utf8"));
  if (s.handoverSha256 !== sha256(join(folder, "handover.json"))) throw new Error("NOT_READY: stage2.json belongs to an earlier stage 1; run the second stage again or delete the file");
  return s;
}

function main(argv) {
  const [command, ...rest] = argv, a = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!["--run-folder", "--log"].includes(rest[i]) || rest[i + 1] === undefined) fail("USAGE", "triage-stage2.mjs plan|verdict --run-folder <dir> [--log <jsonl>]");
    a[rest[i].slice(2)] = rest[i + 1];
  }
  if (!["plan", "verdict"].includes(command) || !a["run-folder"] || (command === "plan" && a.log)) fail("USAGE", "triage-stage2.mjs plan|verdict --run-folder <dir> [--log <jsonl>]");
  return command === "plan" ? plan(a["run-folder"]) : verdict(a["run-folder"], a.log);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + "\n");
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
