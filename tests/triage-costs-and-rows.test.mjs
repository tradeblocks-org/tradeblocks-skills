// Costs per underlying, rows cut by run_sql's limit, stop mode, handover lists, on a real SPY 30 DTE iron condor:
// C3 rows cut by run_sql's row limit, SPX costs on SPY, the stop mode shown for a non-0DTE strategy.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync, cpSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run, summary } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";
import { main, savedRuleSheet } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-run-request.mjs";
import { readConfig, loadScenarios, resolveConfig } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-config.mjs";
import { named } from "./triage-names.mjs";
import { thresholds, fixtures, withRows, c3Rule, triageCase } from "./triage-helpers.mjs";

const ROOT = mkdtempSync(join(tmpdir(), "triage-rows-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));

const SPY_CASE = join(fixtures, "..", "triage-spy", "spy30-ic");
const read = (dir, f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
const SPY_ROWS = read(SPY_CASE, "c3-entries.json");

// --- c3Sql rows cut by run_sql's row limit ---------------------

const { passing, request, ev } = triageCase({ c3: () => ({ entries: withRows(SPY_ROWS), missingRuleDayShare: 0.033, missingRuleDaysRun: "author" }),
  rule: { c3MissingDaysRun: "author", ...c3Rule(30, 3, "exact", { from: "2019-01-01", through: "2025-12-31" }) } });
const withEntries = (entries) => passing({ checks: { ...passing().checks, C3: { ...passing().checks.C3, entries } } });

test("C3 rows fewer than the query's own row count (run_sql's default limit 100 on 347 entries) are refused, naming the limit; all 347 pass", () => {
  assert.equal(SPY_ROWS.length, 347);
  assert.equal(ev().checks.C3.outcome, "pass");
  assert.equal(ev().checks.C3.metrics.maxYearDteMismatchShare, 0);
  assert.throws(() => ev(withEntries(withRows(SPY_ROWS).slice(0, 100))), /^Error: BAD_RESULTS: C3 .*100 of 347 rows.*limit.*1000/);
  // Rows from an older c3Sql (no row count) cannot show a cut: refused, rerun step 3.
  assert.throws(() => ev(withEntries(SPY_ROWS)), /^Error: BAD_RESULTS: C3 .*rows.*triage-run-request\.mjs/);
});

// --- costs per underlying ----------------------------------------------------------

// Synthetic values.
const SPX = { entrySlippage: 0.3, exitSlippage: 0.1, stopLossSlippage: 0.6, openingFees: 2, closingFees: 2 };
const SPY = { entrySlippage: 0.03, exitSlippage: 0.01, stopLossSlippage: 0.06, openingFees: 2, closingFees: 2, underlying: "SPY" };
function spyFolder({ scenarios, base, ruleSheet = (rs) => rs }) {
  const dir = mkdtempSync(join(ROOT, "spy-"));
  const folder = join(dir, "run");
  cpSync(SPY_CASE, folder, { recursive: true });
  rmSync(join(folder, "c3-entries.json"));
  const rs = read(folder, "rule-sheet.json");
  rs.rule_sheet.stop_mode = { value: "minute (intra-minute not offered)", status: "assumed", quote: "" };
  writeFileSync(join(folder, "rule-sheet.json"), JSON.stringify(ruleSheet(rs)));
  writeFileSync(join(dir, "costs.json"), JSON.stringify({ scenarios }));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ costs: { file: "costs.json", base }, verdictLog: "v.jsonl", runRoot: "runs" }));
  const go = () => main(["--settings", join(folder, "source.settings.json"), "--run-folder", named(folder, "SPY30IC")], { HOME: dir, TRIAGE_CONFIG: join(dir, "config.json") });
  return { dir, folder, go };
}

test("a SPY strategy with only an SPX scenario (no underlying = SPX) is refused before anything is written: NO_BASE_COSTS names the next step; never scaled", () => {
  const f = spyFolder({ scenarios: { spx_base: SPX }, base: "spx_base" });
  let message = "";
  assert.throws(f.go, (e) => ((message = e.message), /^NO_BASE_COSTS: /.test(e.message)));
  assert.match(message, /SPY/);
  assert.match(message, /spx_base is for SPX/);
  assert.match(message, /"underlying": "SPY"/, "names how to add the scenario");
  assert.match(message, /costs\.base/, "names where to choose it");
  assert.deepEqual(readdirSync(f.folder).sort(), ["names.json", "rule-sheet.json", "source.settings.json"], "nothing written");
  // A map without SPY, and a SPY entry naming an SPX scenario, are refused the same way.
  assert.throws(spyFolder({ scenarios: { spx_base: SPX }, base: { SPX: "spx_base" } }).go, /^Error: NO_BASE_COSTS: no base cost scenario for SPY/);
  // Already step 1 (triage-config.mjs) names it.
  assert.throws(spyFolder({ scenarios: { spx_base: SPX }, base: { SPY: "spx_base" } }).go, /^Error: SETUP_NEEDED: NO_BASE_COSTS: .*spx_base is for SPX/);
  // The shipped example is an SPX scenario too.
  const ex = spyFolder({ scenarios: {}, base: "x" });
  writeFileSync(join(ex.dir, "config.json"), JSON.stringify({ costs: { example: { confirmedAt: "2026-01-01T00:00:00Z" }, base: "example" }, verdictLog: "v.jsonl", runRoot: "runs" }));
  assert.throws(ex.go, /^Error: NO_BASE_COSTS: .*example is for SPX/);
});

test("with spy_base for SPY the realistic run and cost_2x carry its values; SPX keeps spx_base from the same config", () => {
  const scenarios = { spx_base: SPX, spy_base: SPY };
  const f = spyFolder({ scenarios, base: { SPX: "spx_base", SPY: "spy_base" } });
  const out = f.go();
  assert.equal(out.baseScenario, "spy_base");
  assert.equal(out.cost2xName, "spy_base x2 slippage");
  const { underlying, ...values } = SPY;
  assert.deepEqual(out.costs.base, values);
  assert.deepEqual(out.costs.cost2x, { ...values, entrySlippage: 0.06, exitSlippage: 0.02, stopLossSlippage: 0.12 });
  const file = (role) => read(f.folder, `${role}.settings.json`);
  for (const k of Object.keys(values)) assert.equal(file("author_base")[k], values[k], `author_base ${k}`);
  assert.equal(file("cost_2x").entrySlippage, 0.06);
  assert.equal(file("naive").stopLossSlippage, 0.06);
  assert.match(readFileSync(join(f.folder, "strategy-as-built.md"), "utf8"), /your spy_base costs/);
  // The same config on an SPX strategy picks spx_base; a scenario without underlying stays valid for SPX (today's behaviour).
  const dir = mkdtempSync(join(ROOT, "cfg-"));
  writeFileSync(join(dir, "costs.json"), JSON.stringify({ scenarios }));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ costs: { file: "costs.json", base: { SPX: "spx_base", SPY: "spy_base" } }, verdictLog: "v.jsonl", runRoot: "runs" }));
  const config = readConfig(join(dir, "config.json"));
  assert.deepEqual(loadScenarios(config, "SPX").base, SPX);
  assert.equal(loadScenarios(config, "SPX").baseName, "spx_base");
  assert.equal(resolveConfig({ HOME: dir, TRIAGE_CONFIG: join(dir, "config.json") }).status, "ready");
  // A base map naming a scenario that does not exist is a config gap (step 1), not a surprise at step 3.
  writeFileSync(join(dir, "config.json"), JSON.stringify({ costs: { file: "costs.json", base: { SPX: "spx_base", SPY: "nope" } }, verdictLog: "v.jsonl", runRoot: "runs" }));
  assert.match(resolveConfig({ HOME: dir, TRIAGE_CONFIG: join(dir, "config.json") }).reason, /scenario "nope" not found/);
});

// --- stop_mode on a non-0DTE strategy --------------------------------------------------------------------

test("SPY 30 DTE with a stop: stop_mode intra-minute is refused (Option Omega offers none); 'minute (intra-minute not offered)' is what ran, in strategy-as-built and the saved sheet", () => {
  const scenarios = { spy_base: SPY };
  const bad = spyFolder({ scenarios, base: "spy_base", ruleSheet: (rs) => ({ ...rs, rule_sheet: { ...rs.rule_sheet, stop_mode: { value: "intra-minute", status: "assumed", quote: "" } } }) });
  let message = "";
  assert.throws(bad.go, (e) => ((message = e.message), /^BAD_RULE_SHEET: /.test(e.message)));
  assert.match(message, /minute \(intra-minute not offered\)/);
  assert.deepEqual(readdirSync(bad.folder).sort(), ["names.json", "rule-sheet.json", "source.settings.json"], "nothing written");
  const ok = spyFolder({ scenarios, base: "spy_base" });
  ok.go();
  assert.match(readFileSync(join(ok.folder, "strategy-as-built.md"), "utf8"), /stop loss 200%[^\n]*minute \(intra-minute not offered\)/);
  for (const f of readdirSync(ok.folder).filter((f) => f.endsWith(".settings.json") && f !== "source.settings.json"))
    assert.ok(!read(ok.folder, f).exitConditions.some((g) => g.useIntraMinuteStop), f);
  // A saved non-0DTE backtest: its sheet says the same.
  assert.equal(savedRuleSheet(read(SPY_CASE, "source.settings.json"), "x").rule_sheet.stop_mode.value, "minute (intra-minute not offered)");
});

// --- one not-tested list; checks the verdict does not count ----------------------------------------

function fixtureRun(id) {
  const dir = mkdtempSync(join(ROOT, `${id}-`));
  cpSync(join(fixtures, id), dir, { recursive: true });
  const { report } = run(["--results", join(dir, "check-results.json"), "--summary", join(dir, "summary.md")]);
  return { report, h: read(dir, "handover.json"), text: readFileSync(join(dir, "summary.md"), "utf8") };
}

test("handover notTested and deviations.notRun are the summary's list, liquidity at size included", () => {
  const { h, text } = fixtureRun("A3");
  const liquidity = h.notTested.find((n) => n.id === "liquidity");
  assert.ok(liquidity, "liquidity at size in handover.notTested");
  assert.equal(liquidity.status, "not_run");
  assert.deepEqual(h.deviations.notRun, h.notTested);
  const line = text.split("\n").find((l) => l.startsWith("Not tested: "));
  for (const n of h.notTested) assert.ok(line.includes(n.id === "liquidity" ? "liquidity at size" : n.id), n.id);
});

test("checks after the failed gate (A2) or the C3 stop (A5) carry counted: false and after; counted checks carry counted: true", () => {
  for (const [id, after, first] of [["A2", "gate", "C5"], ["A5", "C3 stop", "C4"]]) {
    const { h } = fixtureRun(id);
    const ids = Object.keys(h.checks);
    for (const c of ids.slice(ids.indexOf(first))) assert.deepEqual([h.checks[c].counted, h.checks[c].after], [false, after], `${id} ${c}`);
    for (const c of ids.slice(0, ids.indexOf(first))) assert.deepEqual([h.checks[c].counted, "after" in h.checks[c]], [true, false], `${id} ${c}`);
  }
});

// ---------------------------------------------------------------------------

test("the exit mix is changed or same (no shifted, no maxShareDiff); a shift is still reported per class", () => {
  const based = (mix, flags) => ev(passing({ runs: { author: "a", author_base: "ab", naive: "n", cost_2x: "c" }, exitMix: mix }), request({}, { author_costs_match_base: false, ...flags }));
  const mix = { author: { "Profit Target": 80, Expired: 20 }, authorBase: { "Profit Target": 40, Expired: 60 } };
  const r = based(mix, {});
  assert.equal(r.exitMix.status, "same");
  assert.ok(!("maxShareDiff" in r.exitMix));
  assert.match(summary(r, thresholds), /^Exit mix: [^\n]*profit target 40\.0 %/m);
  assert.equal(based(mix, { author_closing_order_profit_exit: true }).exitMix.status, "changed");
});

test("vendor numbers keep only the win-rate share check (72 for 72 % is refused); other forms are not policed", () => {
  const v = (vendorNumbers) => ev(passing({ vendorNumbers, authorWinRate: 0.7 }));
  assert.throws(() => v({ winRate: { value: 72, quote: "72 %" } }), /^Error: BAD_RULE_SHEET: vendor_numbers winRate: .*share/);
  assert.equal(v({ winRate: { value: 0.72, quote: "72 %" } }).vendorNumbers.winRate.stated, 0.72);
});

// --- stop_mode where Option Omega offers no intra-minute -------------------------

test("SPY 30 DTE with a stop: only the exact 'minute (intra-minute not offered)' passes; n/a (the old template) and minute are refused naming it", () => {
  const scenarios = { spy_base: SPY };
  for (const value of ["n/a", "minute"]) {
    const bad = spyFolder({ scenarios, base: "spy_base", ruleSheet: (rs) => ({ ...rs, rule_sheet: { ...rs.rule_sheet, stop_mode: { value, status: value === "n/a" ? "n/a" : "assumed", quote: "" } } }) });
    let message = "";
    assert.throws(bad.go, (e) => ((message = e.message), /^BAD_RULE_SHEET: stop_mode /.test(e.message)), value);
    assert.match(message, /write stop_mode "minute \(intra-minute not offered\)"/, value);
    assert.deepEqual(readdirSync(bad.folder).sort(), ["names.json", "rule-sheet.json", "source.settings.json"], `${value}: nothing written`);
  }
  // A source that states minute stops: the same value, stated with its quote, passes.
  const quote = "Stop when the loss on the whole condor reaches 2x the credit received";
  spyFolder({ scenarios, base: "spy_base", ruleSheet: (rs) => ({ ...rs, rule_sheet: { ...rs.rule_sheet, stop_mode: { value: "minute (intra-minute not offered)", status: "stated", quote } } }) }).go();
});
