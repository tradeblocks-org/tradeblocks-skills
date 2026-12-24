// P1 on the marked daily equity of each role's own block, never trade P&L spread over the days held (a calendar held for
// weeks gives PSR = DSR = 1 on the spread series).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, rmSync } from "node:fs";
import { cli, caseFolders, readJson, writeJson, sha256, startedCase, STRONG, openResults, stable, record, captureDir } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";
import { atHurdle } from "./dd-hurdle-helpers.mjs";

const RANGE = { from: "2019-01-02", through: "2024-12-31" };
// A TradeBlocks answer as get_sharpe_inference gives it (local.3), around the synthetic P1 numbers.
const BLOCK = { "SYN author base-costs": "syn-author_base", "SYN author naive": "syn-naive" };
const tb = (p1, strategy, baselineStrategy = null, over = {}) => ({
  ...p1, blockId: BLOCK[strategy] ?? `syn-${strategy}`, strategy, baselineStrategy, baselineBlockId: baselineStrategy && BLOCK[baselineStrategy], series: baselineStrategy ? "excess" : "raw",
  seriesSource: "dailyLog", frequency: "daily", grid: "xnys", window: RANGE, windowSource: "coverage", ...over,
});
const gradeWith = (edit) => {
  const c = startedCase();
  const res = STRONG();
  res.step1.raw = tb(res.step1.raw, "SYN author base-costs");
  res.step1.excess = tb(res.step1.excess, "SYN author base-costs", "SYN author naive");
  edit(res.step1);
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 });
  openResults(c, res);
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  return { g, grade: g.code === 0 && existsSync(join(c.dd, "grade.json")) ? readJson(join(c.dd, "grade.json")) : null };
};

test("a P1 answer on the spread series (no seriesSource) is refused, naming the role's daily log", () => {
  const { g } = gradeWith((s1) => {
    delete s1.raw.seriesSource;
    s1.raw.unobservedDays = "zero";
    s1.raw.blockId = "syn-triage-block";
  });
  assert.equal(g.code, 1);
  assert.match(g.text, /step1\.raw is not on the marked daily equity .*roles\.author_base\.capture/);
});

test("a P1 answer for another label, baseline or range is refused; the right one grades", () => {
  assert.match(gradeWith((s1) => { s1.excess.baselineStrategy = "SYN author"; }).g.text, /step1\.excess is .* not the author_base run .* over the naive run/);
  assert.match(gradeWith((s1) => { s1.raw.strategy = "SYN author slip2x"; }).g.text, /step1\.raw is "SYN author slip2x"/);
  assert.match(gradeWith((s1) => { s1.raw.window = { from: "2020-01-02", through: RANGE.through }; }).g.text, /covers 2020-01-02 to 2024-12-31, not the author_base run's range/);
  const ok = gradeWith(() => {});
  assert.equal(ok.g.code, 0, ok.g.text);
  assert.ok(ok.grade);
});

test("check names each role's capture (trade log and daily log) from the handover's capture id", () => {
  const c = caseFolders();
  const r = cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
  assert.equal(r.code, 0, r.text);
  const roles = readJson(join(c.dd, "handover-check.json")).roles;
  assert.deepEqual(roles.author.capture, { csvPath: join(captureDir(c, "author"), "tradelog.csv"), dailyLogPath: join(captureDir(c, "author"), "dailylog.csv"), trades: 300 });
  assert.equal(roles.author.block, null, "the cost-0 author run needs no P1 block");
  assert.equal(roles.naive.block, "syn-naive");
});

// the artifacts were the two best trades; the sample holds the best days: audit_fills draws it.
import { STRONG as strong } from "./dd-helpers.mjs";

// a vendor cell on a rise at the edge of the broadest stable region is a slope, not a plateau.
const plateauGrade = (axis) => {
  const c = startedCase();
  const res = strong();
  res.step2 = { plateau: [axis] }; atHurdle(res, 110); // N = 100 + DTE's 9 cells + the reused tp sweep's 1
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 });
  openResults(c, res);
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  return { g, grade: g.code === 0 ? readJson(join(c.dd, "grade.json")) : null };
};
const DTE = [21, 24, 27, 30, 33, 36, 39, 42, 59]; // spans PLAN's dte
// the grade sets the region from the cells' Sharpe: [30, 42] at tolerance 0.25 around the best cell 36
const SH = { 21: 0.5, 24: 0.5, 27: 0.5, 30: 0.8, 33: 0.9, 36: 1, 39: 0.9, 42: 0.8, 59: 0.5 };

test("a stable region whose centre is two steps from the vendor cell is a slope, not a plateau -> Reject", () => {
  const edge = plateauGrade(stable("dte", DTE, 30, SH)).grade;
  assert.ok(edge.rejectReasons.includes("vendorCellLabel"), JSON.stringify(edge.rejectReasons));
  const near = plateauGrade(stable("dte", DTE, 33, SH)).grade;
  assert.ok(!near.rejectReasons.includes("vendorCellLabel"), JSON.stringify(near.rejectReasons));
  assert.ok(plateauGrade(stable("dte", DTE, 27, SH)).grade.rejectReasons.includes("vendorCellLabel"), "a vendor cell outside the region is a slope");
});

// the DD line goes to the user's real verdict log; the triage's bytes stay as they were.
import { readFileSync, writeFileSync } from "node:fs";
test("the DD line is appended to the triage's verdict log, joined by the handover sha256; the triage line stays byte-identical", () => {
  const c = startedCase();
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 });
  openResults(c, strong());
  assert.equal(cli("dd-grade.mjs", "grade", "--dd-folder", c.dd).code, 0);
  const triage = readFileSync(c.log, "utf8").replace(/\n$/, ""); // a log whose last line has no newline
  writeFileSync(c.log, triage);
  const r = cli("dd-grade.mjs", "log", "--dd-folder", c.dd);
  assert.equal(r.code, 0, r.text);
  const after = readFileSync(c.log, "utf8");
  assert.ok(after.startsWith(triage + "\n"), "the triage bytes changed");
  const lines = after.split("\n").filter(Boolean);
  assert.equal(lines.length, 2);
  const dd = JSON.parse(lines[1]);
  assert.equal(dd.stage, "dd");
  assert.equal(dd.handoverSha256, JSON.parse(lines[0]).handoverSha256);
  const other = join(c.root, "other.jsonl");
  writeFileSync(other, JSON.stringify({ case: "other", handoverSha256: "0".repeat(64) }) + "\n");
  assert.match(cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--verdict-log", other).text, /is not the triage's verdict log check read/);
});

// both checks are required; leaving the fields out is refused, not skipped.
test("a P1 answer without the TradeBlocks fields and a stable pattern without its grid are refused", () => {
  assert.match(gradeWith((s1) => { s1.raw = { psr: 0.999, dsr: s1.raw.dsr }; }).g.text, /step1\.raw is not on the marked daily equity/);
  // a verdict on a reused sweep takes its grid and per-cell Sharpe from the source DD (plan refuses a source without them)
  assert.equal(plateauGrade({ axis: "dte", pattern: "stable", ...record("dte", "stable") }).g.code, 0);
});

// SPX term quotes sit in their own partition; an audit that read only the same-day one is refused.
test("the fill audit must read every quote partition thresholds.json names for the underlying", () => {
  const one = (fa) => { const c = startedCase(); const res = strong(); res.step3 = { fillAudit: toolAudit([toolTrade("worstDay"), toolTrade("bestDay")], { tradesInRecord: 2, tradesInQuoteRange: 2, ...fa }) };
    writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 }); openResults(c, res);
    return cli("dd-grade.mjs", "grade", "--dd-folder", c.dd); };
  assert.match(one({ underlying: "SPX", quotePartitions: ["SPX", "OTHER"] }).text, /quotePartitions \["SPX"\]/);
  assert.match(one({ underlying: undefined, quotePartitions: undefined }).text, /needs underlying and quotePartitions/);
  assert.equal(one({ underlying: "SPX", quotePartitions: ["SPX"] }).code, 0);
  assert.equal(one({ underlying: "QQQ", quotePartitions: ["QQQ"] }).code, 0);
});
const checked = (c) => cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);

test("a role without its capture: check warns with the folder it looked in and lists P1 not run; an unsafe id is never a path", () => {
  const c = caseFolders(); rmSync(captureDir(c, "naive"), { recursive: true });
  const r = checked(c);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /WARNING: no step-1 statistics for naive \(no verified capture in .*oo-captures/);
  assert.ok(readJson(join(c.dd, "handover-check.json")).notRun.some((x) => /no daily log of the naive run/.test(x.reason)));
  const bad = caseFolders((h) => { h.runs.naive.captureId = "../../x"; });
  assert.match(checked(bad).text, /the handover names no capture id for the naive run/);
});
