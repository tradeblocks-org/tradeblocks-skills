// Shared synthetic inputs of the triage verdict tests (triage-verdict.test.mjs, triage-expiry-and-handover.test.mjs).
// Not a test file: `npm test` runs tests/*.test.mjs only.
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluate } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";
import { readConfig, loadScenarios } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-config.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const skill = join(here, "..", "skills", "is-this-backtest-lambo-or-lada");
export const thresholds = JSON.parse(readFileSync(join(skill, "thresholds.json"), "utf8"));
export const fixtures = join(here, "fixtures", "triage");

export const RULE_FIELDS = thresholds.checks.C1.coreFields.concat(thresholds.checks.C1.secondaryFields);
export const sheet = (status = "n/a", overrides = {}) => ({
  ...Object.fromEntries(RULE_FIELDS.map((f) => [f, { value: "x", status }])),
  ...overrides,
});
export const RANGE = { from: "2020-01-01", through: "2023-12-31" };
// RangeStart + 6, 12, 18 months (+ 24 leaves less than 24 months of RANGE).
export const C8_STARTS = ["2020-07-01", "2021-01-01", "2021-07-01"];
// Cost_2x keeps 4800 / 6000 = 0.8 of the realistic run.
export const NET = { author: 6000, author_base: 6000, cost_2x: 4800 };
// Distinct contract counts of one run and its one contract count (run_sql in step 4).
export const size = (n = 1, contracts = 1) => ({ n, contracts });
// C6 stress windows inside RANGE with these net P&Ls (stress_test name and dates, get_statistics netPl).
export const win = (...pls) => pls.map((netPl, i) => ({ name: `w${i}`, start: "2022-03-01", end: "2022-03-10", netPl }));
export const COST_VALUES = { base: { entrySlippage: 0.1 }, cost2x: { entrySlippage: 0.2 } };
/** C5's raw form: get_statistics rows for topDays 1 to 10 (total without the best `half` days, share of all `all`). */
export const c5 = (pl, share, positiveYearShare = 1, reason) => ({ plWithoutBestDays: Array.from({ length: 10 }, (_, i) => ({ n: i + 1, pl, shareOfTotal: share })), positiveYearShare, ...(reason ? { notRunReason: reason } : {}) });
/** A get_trade_inference answer of a long record without a decline. */
export const answer = (over = {}) => ({ entries: 150, entryDays: 150, closingDays: 500, netPl: 6000, meanPerEntry: 40, ci: { level: 0.95, low: 10, high: 70 }, trend: { slopePerYear: 1, endOfLine: 50, pValue: 0.9 }, status: "resolved", minEntryDays: 32, ...over });
/** C3Sql rows as run_sql returns them: each row carries the query's total row count (`rows`). */
export const withRows = (entries) => entries.map((x) => ({ ...x, rows: entries.length }));
/** Get_rule_calendar arguments of the run request for one weekday. */
export const c3Rule = (dteDays, weekday, selection = "firstAtLeast", range = RANGE) => ({ c3Rule: {
  rule: { entryWeekdays: [weekday], dte: dteDays, selection, entryWindow: { from: "10:00", to: "10:00" } },
  dateRange: { start: range.from, end: range.through },
  recordEnd: range.through,
} });

/**
 * passing / request / split / ev around one default C3: `c3` is the check-results C3 object (a function, called per
 * passing()), `rule` the run request's c3Rule part. Tests change one thing at a time.
 */
export function triageCase({ c3, rule, name = "synthetic", runAt = "2026-01-01T00:00:00Z" }) {
  function passing(overrides = {}) {
    return {
      case: name,
      runAt,
      source: null,
      ruleSheet: sheet(),
      runs: { author: "a", naive: "n", cost_2x: "c" },
      captureIds: { author: "cap-a", naive: "cap-n", cost_2x: "cap-c" },
      runSizes: { a: size(), n: size(), c: size(), ab: size() },
      c4Coverage: { source: "caller" },
      // Raw TradeBlocks numbers: get_statistics netPl per role (realistic = author here).
      netPl: { ...NET },
      checks: {
        // 2020-01 .. 2023-04 = 40 calendar months.
        C2: { entries: 150, firstPeriod: "2020-01", lastPeriod: "2023-04" },
        C3: c3(),
        C4: { metrics: { point: 12, ciLow: 3, ciHigh: 21 } },
        C5: c5(4000, 0.2),
        // Average month 6000 / 40 = 150: the worst window is 2 average months.
        C6: { windowNetPl: win(-300, 100, 50) },
        // C8: the realistic run from each later start of the run request (no stop: C9 n/a).
        C8: { starts: C8_STARTS.map((startDate) => ({ startDate, netPl: 4000 })) },
      },
      ...overrides,
    };
  }
  // The run request as triage-run-request.mjs writes it (synthetic costs).
  function request(overrides = {}, flags = {}) {
    return {
      flags: { author_costs_match_base: true, author_without_intra_minute: false, author_has_stop: false, author_closing_order_profit_exit: false, ...flags },
      baseScenario: "b",
      cost2xName: "b x2 slippage",
      costsExample: false,
      costs: COST_VALUES,
      zeroCostFields: [],
      range: RANGE,
      c8Starts: C8_STARTS,
      ...rule,
      returnBasis: { startingFunds: 100000, allocationPercentage: 0, maxContractsPerTrade: 1, ignoreMarginRequirements: true },
      runs: [],
      ...overrides,
    };
  }
  // Check-results.json and the run folder's other files, from one test object; the run
  // request asks for the test's runs unless it lists its own.
  const split = ({ runs, blockId = "b", captureIds = {}, source, ruleSheet, variantsTried = null, vendorNumbers, tradeInference, ...rest }, rr = request()) => ({
    // By default every run has an answer that agrees with its net P&L.
    results: { ...rest, tradeInference: tradeInference ?? Object.fromEntries(Object.keys(runs).map((role) => [role, answer({ netPl: rest.netPl?.[role] ?? 6000 })])) },
    folder: {
      runRequest: rr?.runs?.length || !rr ? rr : { ...rr, runs: Object.entries(runs).map(([role, label]) => ({ role, label })) },
      pluginResult: { block_id: blockId, runs: Object.fromEntries(Object.entries(runs).map(([role, label]) => [role, { label, capture_id: captureIds[role] ?? `cap-${role}` }])) },
      ruleSheet: { source, rule_sheet: ruleSheet, variants_tried: variantsTried, ...(vendorNumbers ? { vendor_numbers: vendorNumbers } : {}) },
    },
  });
  const ev = (all = passing(), rr = request(), opts) => {
    const { results, folder } = split(all, rr);
    return evaluate(results, folder, thresholds, opts);
  };
  return { passing, request, split, ev };
}

// One cost scenario (Option Omega field values) for the run-request tests.
export const BASE_COSTS = { entrySlippage: 0.3, exitSlippage: 0.1, stopLossSlippage: 0.6, openingFees: 2, closingFees: 2 };
/** A local config in `dir` with a cost file of `scenarios` and `base`; returns its scenarios for `underlying` (loadScenarios). */
export function scenariosIn(dir, { scenarios = { base: BASE_COSTS }, base = "base", underlying } = {}) {
  const d = mkdtempSync(join(dir, "rq-"));
  writeFileSync(join(d, "costs.json"), JSON.stringify({ scenarios }));
  writeFileSync(join(d, "config.json"), JSON.stringify({ costs: { file: join(d, "costs.json"), base }, verdictLog: "v.jsonl", runRoot: "runs" }));
  return loadScenarios(readConfig(join(d, "config.json")), underlying);
}
