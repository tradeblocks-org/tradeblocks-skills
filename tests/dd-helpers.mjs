// Shared synthetic inputs of the is-this-strategy-tradable tests. Not a test file.
// tests/fixtures/dd/handover: an invented triage run folder in the real lambo-handover/1 shape, with TradeBlocks'
// get_block_info answers; its captures are written into the case's own data folder (XDG_DATA_HOME).
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const skill = join(here, "..", "skills", "is-this-strategy-tradable");
export const thresholds = JSON.parse(readFileSync(join(skill, "thresholds.json"), "utf8"));
const fixture = join(here, "fixtures", "dd", "handover");

export const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));
export const writeJson = (f, o) => writeFileSync(f, JSON.stringify(o, null, 2) + "\n");
export const sha256 = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");

/** Runs a skill script; never throws. */
export function cli(script, ...args) {
  // the case's captures sit beside its DD folder
  const dd = args[args.indexOf("--dd-folder") + 1] ?? here;
  const r = spawnSync(process.execPath, [join(skill, "scripts", script), ...args], { encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: join(dirname(dd), "data") } });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "", text: `${r.stdout}${r.stderr}` };
}

/**
 * A run folder from the synthetic handover (real lambo-handover/1 shape), a DD folder with tb-block.json and a verdict
 * log holding the handover's sha256. `edit(handover)` changes the handover before it is written.
 */
export function caseFolders(edit = () => {}) {
  const root = mkdtempSync(join(tmpdir(), "dd-test-"));
  const run = join(root, "run"), dd = join(root, "dd"), log = join(root, "verdicts.jsonl");
  cpSync(fixture, run, { recursive: true });
  cpSync(fixture, dd, { recursive: true, filter: (s) => s === fixture || s.endsWith("tb-block.json") });
  const h = readJson(join(run, "handover.json"));
  for (const r of Object.values(h.runs)) { // each role's verified oo-capture
    const dir = join(root, "data", "tradeblocks", "oo-captures", r.captureId);
    mkdirSync(dir, { recursive: true });
    writeJson(join(dir, "verification.json"), { id: r.captureId, trades: 300 });
    for (const x of ["tradelog.csv", "dailylog.csv"]) writeFileSync(join(dir, x), "synthetic\n");
  }
  edit(h);
  writeJson(join(run, "handover.json"), h);
  writeFileSync(log, JSON.stringify({ case: "synthetic", handoverSha256: sha256(join(run, "handover.json")) }) + "\n");
  return { root, run, dd, log, handover: h };
}

/** The capture folder of a role of case `c`. */
export const captureDir = (c, role) => join(c.root, "data", "tradeblocks", "oo-captures", c.handover.runs[role].captureId);

/** Unclear with the given caps; capReasons as Lambo writes them (metric keys). */
export const unclear = (caps, assumed = []) => (h) => {
  h.verdict = { ...h.verdict, value: "unclear", capping: caps.map((c) => c.id) };
  h.deviations.capReasons = caps;
  h.deviations.assumedCoreFields = assumed;
  for (const c of caps) h.checks[c.id].outcome = "cap";
};

/** the optimizations the synthetic plateau verdicts rest on, reused from an earlier DD folder. */
export const SWEEPS = { dte: { name: "dte sweep", id: "SYN-OPT-DTE" }, profitTarget: { name: "tp sweep", id: "SYN-OPT-TP" },
  stop: { name: "stop sweep", id: "SYN-OPT-STOP" }, entryTime: { name: "time sweep", id: "SYN-OPT-TIME" } };

/** the cells an earlier DD saved for a sweep over `range` (they enter the hurdle N
 *  and the trial variance): PLAN's dte = GRID (39 cells) peaked at the vendor cell 35; any other range its two ends, the
 *  vendor cell at the low end. Every reused sweep counts, verdict or not, so PLAN's
 *  profitTarget sweep adds its high end: N = 100 + 39 + 1 = 140. */
export const cellsOver = (axis, range) => axis === "dte" && range[0] === GRID[0] && range[1] === GRID.at(-1)
  ? { axis, grid: GRID, sharpe: peak(GRID, 35), vendorCell: 35 } : { axis, grid: range, sharpe: { [range[0]]: 1, [range[1]]: 0.9 }, vendorCell: range[0] };

/** An earlier DD folder that ran SWEEPS, its saved cells over the plan `neighbourhood`; the plan's `reused` list naming
 *  the sweeps of that neighbourhood's axes. */
export function reusedOf(root, neighbourhood = PLAN.plateau.neighbourhood) {
  const src = join(root, "earlier-dd");
  if (!existsSync(src)) {
    mkdirSync(src);
    const runs = Object.values(SWEEPS).map((x) => ({ name: x.name, kind: "optimization" }));
    writeJson(join(src, "run-list.json"), { approved: true, runs, used: runs.map((r) => r.name) });
  }
  const axes = Object.keys(SWEEPS).filter((a) => neighbourhood[a]);
  writeJson(join(src, "dd-results.json"), { step2: { plateau: axes.map((a) => ({ optimization: SWEEPS[a].name, ...cellsOver(a, neighbourhood[a]) })) } });
  return axes.map((a) => ({ name: SWEEPS[a].name, kind: "optimization", sourceDd: src, id: SWEEPS[a].id }));
}

/** The optimum check's record of an axis verdict (references/dd.md step 2). */
export const record = (axis, pattern, tolerance = 0.25) => ({ optimization: SWEEPS[axis].name,
  optimumCheck: { skill: "is-this-optimum-real", version: "test", inputs: { optimizationId: SWEEPS[axis].id, metric: "sharpeRatio", tolerance }, pattern } });

/** Option Omega Sharpe per cell: 1 at `best`, `drop` lower per grid step away from it. */
export const peak = (grid, best, drop = 0.05) => Object.fromEntries(grid.map((x, i) => [x, +(1 - drop * Math.abs(i - grid.indexOf(best))).toFixed(4)]));

/** A stable verdict as the DD saves it: grid, per-cell Sharpe, vendor cell and the optimum check's record. */
export const stable = (axis, grid, vendorCell, sharpe = peak(grid, vendorCell), over = {}) =>
  ({ axis, pattern: "stable", grid, sharpe, vendorCell, ...record(axis, "stable"), ...over });

/** check + start (+ ok) + intake + plan, the steps before any DD number. */
export function startedCase(edit, ok) {
  const c = caseFolders(edit);
  const chk = cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
  const st = cli("dd-run-request.mjs", "start", "--dd-folder", c.dd, ...(ok ? ["--ok", ok] : []));
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: PLAN.vendorTrials }); // before plan
  const reused = reusedOf(c.root);
  writeJson(join(c.root, "plan.json"), { ...PLAN, reused });
  const pl = cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "plan.json"));
  return { ...c, chk, st, pl, reused };
}

/** dd-results.json opened by `results` (plan sha256, openedAt), then the answers added. The
 *  record, grid, Sharpe and vendor cell of a verdict on a reused sweep are the earlier DD's, so they move into its
 *  dd-results.json, and the frozen plan names them as plan would (id, record), before results. */
export function openResults(c, res) {
  const f = join(c.dd, "dd-results.json"), src = join(c.root, "earlier-dd"), TAKEN = ["optimumCheck", "grid", "sharpe", "vendorCell"];
  const onSweep = (res.step2?.plateau ?? []).filter((p) => Object.values(SWEEPS).some((x) => x.name === p.optimization));
  if (!existsSync(f) && onSweep.length && existsSync(src)) { // the test's fields over the cells the source saved
    const saved = readJson(join(src, "dd-results.json")).step2.plateau;
    writeJson(join(src, "dd-results.json"), { step2: { plateau: saved.map((x) => { const p = onSweep.find((y) => y.optimization === x.optimization);
      return p ? { ...x, axis: p.axis, ...Object.fromEntries(TAKEN.filter((k) => k in p).map((k) => [k, p[k]])) } : x; }) } });
    res = { ...res, step2: { ...res.step2, plateau: res.step2.plateau.map((p) => onSweep.includes(p) ? Object.fromEntries(Object.entries(p).filter(([k]) => !TAKEN.includes(k))) : p) } };
    const pf = join(c.dd, "dd-plan.json"), pl = readJson(pf); // what plan reads from such a source: the id, record true
    writeJson(pf, { ...pl, reused: (pl.reused ?? []).map((r) => { const p = onSweep.find((x) => x.optimization === r.name);
      return p?.optimumCheck ? { ...r, id: p.optimumCheck.inputs?.optimizationId ?? null, record: true } : r; }) });
  }
  if (!existsSync(f)) {
    cli("dd-run-request.mjs", "results", "--dd-folder", c.dd);
    res = withTrialVariance(c, res);
  }
  const o = existsSync(f) ? readJson(f) : {};
  writeJson(f, { ddPlanSha256: o.ddPlanSha256, openedAt: o.openedAt, ...res });
}

/** P1 asked with the trial variance the grade prints from the step-2 cells (what the agent passes), unless the
 *  test set one: var_samp of the daily Sharpe over the unique cells with a Sharpe, the vendor cell once. The cells
 *  of every reused sweep of the plan and of every own sweep the results save, verdict or not. */
function withTrialVariance(c, res) {
  const pf = join(c.dd, "dd-plan.json"), reused = existsSync(pf) ? readJson(pf).reused ?? [] : [];
  const fromSource = reused.map((re) => {
    const f = join(re.sourceDd, "dd-results.json"), saved = existsSync(f) ? readJson(f).step2?.plateau ?? [] : [];
    const x = saved.find((y) => y.optimization === re.name) ?? saved.find((y) => y.axis === re.axis);
    return x?.sharpe ? { ...x, grid: x.grid ?? Object.keys(x.sharpe).map(Number).sort((u, v) => u - v) } : null; // the form without a record saved no grid
  });
  const sweeps = [...fromSource, ...(res.step2?.plateau ?? []).filter((p) => !reused.some((r) => r.name === p.optimization))];
  if (!sweeps.length || !sweeps.every((p) => p && Array.isArray(p.grid) && p.sharpe)) return res;
  const xs = sweeps.flatMap((p, k) => p.grid.filter((x) => k === 0 || x !== p.vendorCell).map((x) => p.sharpe[String(x)])).filter(Number.isFinite).map((x) => x / Math.sqrt(252));
  const m = xs.reduce((a, x) => a + x, 0) / xs.length, v = xs.length > 1 ? xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1) : 0;
  const step1 = Object.fromEntries(Object.entries(res.step1 ?? {}).map(([k, x]) => [k, x && typeof x === "object" && !("trialSharpeVariance" in x) && v > 0 ? { ...x, trialSharpeVariance: v } : x]));
  return { ...res, step1 };
}

export const PLAN = {
  minImprovement: { metric: "percent", value: 30 },
  vendorTrials: 100,
  plateau: { neighbourhood: { dte: [21, 59], profitTarget: [25, 75] }, tolerance: 0.25 }, // dte = GRID
  filters: [],
  runs: [{ name: "dte sweep", kind: "optimization" }],
};

/** One P1 answer (assumed interface above). */
export const p1 = ({ psr, dsr, sharpe = 0.05, observations = 1500, minTrl = 400, breakEvenTrials = 1 }) => ({
  observations, sharpe, skew: -0.5, kurtosis: 6, psr, dsr, expectedMaxSharpe: {}, breakEvenTrials, minTrl,
});

/** The fixture's role labels and range (tests/fixtures/handover). */
export const ROLES = { author_base: "SYN author base-costs", naive: "SYN author naive", cost_2x: "SYN author slip2x" };
export const RANGE = { from: "2019-01-02", through: "2024-12-31" };

/** A P1 answer as TradeBlocks gives it: the role's own block and daily log, optionally over the naive block. */
export const tbP1 = (answer, role = "author_base", baseRole = null) => ({
  blockId: `syn-${role}`, strategy: ROLES[role], baselineBlockId: baseRole && `syn-${baseRole}`, baselineStrategy: baseRole && ROLES[baseRole],
  series: baseRole ? "excess" : "raw", seriesSource: "dailyLog", frequency: "daily", capitalBasis: { mode: "fixed", amount: 100000 },
  grid: "xnys", missingSessions: "refused", window: RANGE, windowSource: "coverage", ...answer,
});

/** A stable pattern as the DD saves it: the swept cells (39, one per day over PLAN's dte), their Sharpe (the region [30, 40] around the vendor cell) and the record. */
const GRID = Array.from({ length: 39 }, (_, i) => 21 + i);

/** dd-results.json: step 1 from P1 (raw and excess over naive), step 2 plateau, step 4 stress. */
export function results({ raw, excess, gridCells, plateau = "plateau", pattern = "stable", stress = 3, pairedP = 0.01, oos = 2000 }) {
  return {
    step1: { raw: raw && tbP1(raw), excess: excess && tbP1(excess, "author_base", "naive"), pairedP, oosObservations: oos },
    step2: { ...(gridCells === undefined ? {} : { gridCells }), plateau: [{ axis: "dte", vendorCellLabel: plateau, pattern, ...(pattern === "stable" ? { grid: GRID, sharpe: peak(GRID, 35), vendorCell: 35 } : {}), ...record("dte", pattern) }] },
    step4: { stressPeriodsInRecord: stress },
    notRun: [],
  };
}

/** Writes intake + results (with the current plan's sha256) and runs the grade. */
export function graded(c, { trackRecord = "backtest-only", vendorTrials = 100, res }) {
  writeJson(join(c.dd, "intake.json"), { trackRecord, vendorTrials });
  openResults(c, res);
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  const grade = existsSync(join(c.dd, "grade.json")) ? readJson(join(c.dd, "grade.json")) : null;
  const report = existsSync(join(c.dd, "report.md")) ? readFileSync(join(c.dd, "report.md"), "utf8") : "";
  return { g, grade, page1: report.split("<!-- page 2 -->")[0] };
}

/** Strong results: pass every step-1 rule at the hurdle N (vendor 100 + grid 39 + 1 = 140), plateau at the vendor cell. */
export const STRONG = () => results({
  raw: p1({ psr: 0.999, dsr: { 1: 0.999, 10: 0.999, 100: 0.99, 140: 0.99, 1000: 0.97 } }),
  excess: p1({ psr: 0.995, dsr: { 1: 0.995, 10: 0.99, 100: 0.98, 140: 0.97, 1000: 0.9 }, breakEvenTrials: 600 }),
});
