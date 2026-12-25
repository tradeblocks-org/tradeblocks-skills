#!/usr/bin/env node
// Grade caps, verdict, report and DD log line of is-this-strategy-tradable (DD step 6). Computes no statistic: every
// number comes from TradeBlocks through dd-results.json; this script only applies thresholds.json to them.
//
//   grade --dd-folder D   reads start.json, intake.json, dd-plan.json, dd-results.json, handover-check.json (the
//         triage's C4, C6 and cost grid) and run-list.json -> D/grade.json {grade, caps, rejectReasons, verdict, outcome, naiveLine, ...} and D/report.md
//   trials --dd-folder D   prints the hurdle N and the trial Sharpe variance from the step-2 cells for the step-1 P1 calls;
//         writes nothing (references/dd.md step 1)
//   log   --dd-folder D [--test]   appends one {stage:"dd", ...} line to the triage's verdict log that check read;
//         refused when dd-plan.json or dd-results.json changed after the grade; --test (a test DD) copies that log to
//         D/verdict-log.test.jsonl and appends there only, its line carrying test: true; refused for an interim grade
//         (step 1 neither saved nor listed not run by the agent)
// Errors: "dd-grade: REFUSED: <why and the next step>", exit 1.
import { existsSync, readFileSync, writeFileSync, appendFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SKILL, THRESHOLDS, args, refuse as refuseWith, readJson as read, writeJson, sha256, axisNum, canonical, sourceRecord, sourceCells, noSharpe } from "./dd-lib.mjs";

const NAME = "dd-grade";
const refuse = (why) => refuseWith(NAME, why);
const readJson = (file, hint) => read(NAME, file, hint);
const S = THRESHOLDS.steps, GRADES = ["A", "B", "C"];
const OPS = { "<": (x, v) => x < v, "<=": (x, v) => x <= v, ">=": (x, v) => x >= v, "!=": (x, v) => x !== v };
const NAIVE_INDEX_LINE = "Premium only: the edge is the option premium, not this strategy's rules; the data do not tell it apart from its naive version.";
// a DSR-only failure is a selection hurdle, not "premium only".
const luckLine = (n, dsr) => `Edge not distinguishable from selection luck at ${n} trials: the DSR of the excess over naive is ${dsr} (the PSR of the excess passes).`;
const at = (a, file) => join(a["dd-folder"], file);
const worse = (g, max) => GRADES[Math.max(GRADES.indexOf(g), GRADES.indexOf(max))];

/** "stable" only with the vendor cell inside the stable region (set from the
 *  cells' Sharpe, so it may lie away from the vendor cell) and at least one grid step from both edges, else "slope". */
function slope(p) {
  const i = (v) => p.grid.indexOf(v), [lo, hi] = p.region;
  return i(lo) < i(p.vendorCell) && i(p.vendorCell) < i(hi) ? "stable" : "slope";
}

/** the stable region is the connected run of cells around the axis's global best cell whose metric
 *  is at least (1 - tolerance) x that best (is-this-optimum-real's stability rule, anchored at the global best). */
function regionAt(p, tol) {
  const v = p.grid.map((x) => p.sharpe[String(x)]);
  let b = 0; v.forEach((x, k) => { if (x > v[b]) b = k; });
  let lo = b, hi = b;
  while (lo > 0 && v[lo - 1] >= (1 - tol) * v[b]) lo--;
  while (hi < v.length - 1 && v[hi + 1] >= (1 - tol) * v[b]) hi++;
  return { best: p.grid[b], region: [p.grid[lo], p.grid[hi]] };
}

// Patterns of the optimum check that do not depend on the tolerance (best cell on the grid edge, flat grid).
const TOLERANCE_FREE = ["boundary", "flat"];

/** Per plan axis: the grid spans the plan's neighbourhood; the label comes from the optimum check's pattern, for stable
 *  from the region the grade sets itself; with the per-cell metric the verdict at the plan tolerance and at its
 *  neighbours in thresholds.json step 0 plateauTolerance is reported for every pattern. */
function plateauOf(p, plan, own, reused, notRun) {
  const nb = plan.plateau?.neighbourhood?.[p.axis], n = (v) => axisNum(p.axis, v);
  if (Array.isArray(p.grid) && Array.isArray(nb) && (n(p.grid[0]) !== n(nb[0]) || n(p.grid.at(-1)) !== n(nb[1])))
    refuse(`step2.plateau ${p.axis}: the grid runs ${p.grid[0]} to ${p.grid.at(-1)}, the plan neighbourhood ${p.axis} is [${nb.join(", ")}]: save the optimization's cells over the plan's range`);
  optimumCheck(p, plan, own, reused);
  const pattern = p.optimumCheck.pattern, base = S["2"].labels[pattern]; // the pattern is the record's
  if (!base || pattern === "slope")
    refuse(`step2.plateau ${p.axis}: the optimum check's pattern ${JSON.stringify(pattern)} is not one of ${Object.keys(S["2"].labels).filter((k) => k !== "slope").join(", ")}; map its answer as references/dd.md step 2 says`);
  const cells = Array.isArray(p.grid) && p.grid.includes(p.vendorCell) && p.sharpe != null && typeof p.sharpe === "object", missing = cells ? noSharpe(p) : [];
  const best = cells && !missing.length ? Math.max(...p.grid.map((x) => p.sharpe[String(x)])) : null;
  const none = !cells ? "no grid, per-cell Sharpe and vendor cell in the grid saved" : missing.length ? `cell${missing.length > 1 ? "s" : ""} ${missing.join(", ")} without a Sharpe: the grade sets no region` : !(best > 0) ? `the best cell's Sharpe ${best} is not positive: no stable region` : null;
  // a stable pattern over a cell without a Sharpe has no region the grade can set: no label, listed not run
  if (pattern === "stable" && missing.length) {
    notRun.push({ step: 2, item: `plateau ${p.axis}`, reason: `stable pattern of ${p.optimization}, but ${none}: no label` });
    return { label: null, sensitivity: { axis: p.axis, pattern, label: "none", notComputed: none } };
  }
  if (pattern === "stable" && none)
    refuse(`step2.plateau ${p.axis}: a stable pattern needs grid (the swept cells in order), sharpe {cell: Option Omega's Sharpe} for every cell (the grade sets the region) and vendorCell in the grid, and a positive best cell (${none}; references/dd.md step 2)`);
  if (none) return { label: base, sensitivity: { axis: p.axis, pattern, label: base, notComputed: none } };
  const tol = plan.plateau.tolerance, list = [...new Set([].concat(S["0"].defaults.plateauTolerance, tol))].sort((x, y) => x - y), k = list.indexOf(tol);
  const at = [tol, list[k - 1], list[k + 1]].filter((t) => t != null).map((t) => {
    const r = regionAt(p, t), byRegion = S["2"].labels[slope({ ...p, region: r.region })];
    return { tolerance: t, label: pattern === "stable" ? byRegion : t === tol || TOLERANCE_FREE.includes(pattern) ? base : byRegion, region: r.region, best: r.best };
  });
  // the optimum check's own label and the grade's can differ
  const note = at[0].label !== base ? `the optimum check${p.reusedFrom ? ` of the source DD ${p.reusedFrom}` : ""} recorded ${pattern} (${base}); the grade's region rule gives ${at[0].label}` : null;
  return { label: at[0].label, sensitivity: { axis: p.axis, pattern, best: at[0].best, at, flipsAt: at.slice(1).filter((x) => x.label !== at[0].label).map((x) => x.tolerance), note } };
}

/** a reused optimization's record, grid, Sharpe and vendor cell come from its source DD's
 *  dd-results.json, never typed; without a record there its axis is listed not run (no verdict). */
function withSource(p, reused, notRun) {
  const re = reused.find((r) => r.name === p.optimization && r.kind === "optimization");
  if (!re && p.optimumCheck == null) { // its cells count in N; without the record it has no label
    notRun.push({ step: 2, item: `plateau ${p.axis}`, reason: `no optimum-check record for ${p.optimization} (its cells are counted): no label; save is-this-optimum-real's verdict to get one` });
    return [];
  }
  if (!re) return [p];
  const file = join(re.sourceDd, "dd-results.json"), src = re.record ? sourceRecord(readJson(file), re.name) : null;
  if (re.record && !src) refuse(`${file} no longer holds the optimum-check record of ${re.name} that plan read: restore it, or start a new DD folder`);
  for (const k of ["optimumCheck", "grid", "sharpe", "vendorCell"]) if (p[k] !== undefined && (!src || canonical(p[k]) !== canonical(src[k])))
    refuse(`step2.plateau ${p.axis}: ${k} of the reused ${re.name} ${src ? `differs from the source record in ${file}` : `is typed, but ${file} has no optimum-check record for it`}: leave ${k} out, the grade takes it from the source`);
  if (!src) {
    notRun.push({ step: 2, item: `plateau ${p.axis}`, reason: `source DD ${re.sourceDd} has no optimum-check record for ${re.name} in the current form: no label from it` });
    return [];
  }
  return [{ ...p, ...src, reusedFrom: re.sourceDd }];
}

/** the hurdle N's grid cells and the trial Sharpe variance come from the per-cell Sharpe of
 *  every optimization the DD rests on, never typed: each reused one of the plan (from its source DD) and each used one
 *  of the run list (its cells saved in step2.plateau), with or without a verdict, so a missing verdict costs a label,
 *  never trials. Unique cells (the vendor cell lies in every one-axis sweep and counts once); var_samp of the daily
 *  Sharpe (annual / sqrt 252) over the cells with a Sharpe (a cell without one counts in N only), null below
 *  2 such cells. A typed value that differs is refused naming the computed one. */
function gridOf(plateau, reused, own, s2) {
  const axes = new Set(), runs = new Set(), opts = [...reused.filter((r) => r.kind === "optimization"), ...own.filter((r) => r.kind === "optimization" && !reused.some((x) => x.name === r.name))];
  for (const p of plateau) {
    if (runs.has(p.optimization)) refuse(`step2.plateau ${p.axis}: ${p.optimization} is named for two axes: one axis per optimization; run one optimization per axis and save one verdict each`);
    runs.add(p.optimization);
  }
  for (const p of plateau) {
    const ax = `step2.plateau ${p.axis}`, re = reused.some((r) => r.name === p.optimization);
    if (!opts.some((r) => r.name === p.optimization))
      refuse(`${ax}: optimization ${JSON.stringify(p.optimization ?? null)} is no used optimization of run-list.json and no reused one of the plan: name the run the optimizer ran as`);
    if ((re || p.optimumCheck != null) && axes.has(p.axis)) refuse(`${ax}: two verdicts on ${p.axis}: save one verdict per plan axis`);
    if (re || p.optimumCheck != null) axes.add(p.axis);
  }
  // one sweep per axis (dd.md "unique cells"); runs refuses a second one, the grade too
  const by = new Map();
  for (const r of opts) {
    const x = reused.includes(r) ? r.axis : Object.keys(r.ranges ?? {})[0];
    if (x && by.has(x)) refuse(`${r.name} sweeps ${x}, which ${by.get(x)} sweeps already: one sweep per axis, its cells count once in N; start a new DD folder whose run list sweeps each axis once (dd-run-request.mjs runs refuses a second sweep)`);
    if (x) by.set(x, r.name);
  }
  const sweeps = opts.map((r) => {
    const p = plateau.find((x) => x.optimization === r.name);
    if (!reused.includes(r)) {
      const ok = p && Array.isArray(p.grid) && p.grid.length && p.grid.includes(p.vendorCell) && p.sharpe != null && typeof p.sharpe === "object";
      if (!ok) refuse(`${r.name} is a used optimization of run-list.json without saved cells: save its axis, grid (the swept cells in order), sharpe {cell: Option Omega's Sharpe, null for a cell without one} and vendorCell in step2.plateau, with or without the optimum check's record: it enters the hurdle N and the trial variance (references/dd.md step 2)`);
      const swept = Object.keys(r.ranges ?? {})[0];
      if (swept && p.axis !== swept) refuse(`step2.plateau ${p.axis}: ${r.name} swept ${swept} (run-list.json): save its cells under axis ${swept}`);
      // grid ends = the plan neighbourhood (run-list ranges), verdict or not, as plateauOf
      const nb = r.ranges?.[swept], n = (v) => axisNum(p.axis, v);
      if (Array.isArray(nb) && (n(p.grid[0]) !== n(nb[0]) || n(p.grid.at(-1)) !== n(nb[1])))
        refuse(`step2.plateau ${p.axis}: the grid runs ${p.grid[0]} to ${p.grid.at(-1)}, the plan neighbourhood ${p.axis} is [${nb.join(", ")}]: save the optimization's cells over the plan's range`);
      return { name: r.name, ...p };
    }
    const file = join(r.sourceDd, "dd-results.json"), c = sourceCells(readJson(file), r.name, r.axis);
    if (c.error) refuse(`${file} no longer holds the cells of ${r.name} that plan read (${c.error}): restore it, or start a new DD folder`);
    if (p && c.axis !== p.axis) refuse(`step2.plateau ${p.axis}: the reused ${r.name} sweeps ${c.axis} (the frozen plan): save its verdict under axis ${c.axis}`);
    return { name: r.name, ...c };
  });
  if (!sweeps.length) {
    for (const k of ["gridCells", "trialSharpeVariance"]) if (s2[k] != null) refuse(`step2.${k} ${s2[k]} without a step-2 optimization: leave it out`);
    return { cells: 0, tsv: null, withoutSharpe: [] };
  }
  const all = sweeps.flatMap((p, k) => p.grid.filter((x) => k === 0 || x !== p.vendorCell).map((x) => p.sharpe[String(x)]));
  const xs = all.filter(Number.isFinite).map((x) => x / Math.sqrt(252));
  const mean = xs.reduce((a, x) => a + x, 0) / xs.length, v = xs.length > 1 ? xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1) : 0;
  const cells = all.length, tsv = v > 0 ? v : null;
  const withoutSharpe = sweeps.map((p) => ({ optimization: p.name, axis: p.axis, cells: noSharpe(p) })).filter((x) => x.cells.length);
  if (s2.gridCells != null && s2.gridCells !== cells)
    refuse(`step2.gridCells ${s2.gridCells} is not the ${cells} unique cells of the step-2 optimizations (the vendor cell once): leave gridCells out, the grade counts them`);
  if (s2.trialSharpeVariance != null && !sameValue(s2.trialSharpeVariance, tsv))
    refuse(`step2.trialSharpeVariance ${s2.trialSharpeVariance} is not ${tsv}, the variance of the daily Sharpe over those ${cells} cells: leave it out, the grade computes it`);
  return { cells, tsv, withoutSharpe };
}

// Floats from run_sql and from the grade agree to rounding only.
const sameValue = (x, y) => x === y || (Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9 * Math.abs(y));

/** a verdict on an optimization names it (a used one of this DD or a reused one) and
 *  carries is-this-optimum-real's record. */
function optimumCheck(p, plan, own, reused) {
  const ax = `step2.plateau ${p.axis}`, re = reused.find((r) => r.name === p.optimization && r.kind === "optimization");
  if (!re && !own.some((r) => r.name === p.optimization && r.kind === "optimization"))
    refuse(`${ax}: optimization ${JSON.stringify(p.optimization ?? null)} is no used optimization of run-list.json and no reused one of the plan: name the run the optimizer ran as`);
  const oc = p.optimumCheck, i = oc?.inputs;
  if (oc == null) refuse(`${ax}: no optimumCheck record: save is-this-optimum-real's verdict as {skill, version, inputs {optimizationId, metric, tolerance}, pattern} (references/dd.md step 2)`);
  if (oc.skill !== "is-this-optimum-real" || !(typeof oc.version === "string" && oc.version) || typeof i?.optimizationId !== "string" || typeof i?.metric !== "string")
    refuse(`${ax}: optimumCheck needs skill "is-this-optimum-real", its version, inputs {optimizationId, metric, tolerance} and pattern`);
  if (i.tolerance !== plan.plateau.tolerance) refuse(`${ax}: the optimum check's tolerance ${i.tolerance} is not the plan's ${plan.plateau.tolerance}: run it at the plan's tolerance`);
  if (re && i.optimizationId !== re.id) refuse(`${ax}: the optimum check's optimizationId ${i.optimizationId} is not the reused ${re.name}'s ${re.id}`);
}

/** a TradeBlocks P1 answer must be the role's own marked daily equity (daily log) in the block check verified, over
 *  the naive role block, on its range, fixed capital and grid, with the step-2 trial variance when step 2 gave one. */
function p1Series(s1, hc, tsv) {
  const same = (x, y) => (x ?? "").toLowerCase() === (y ?? "").toLowerCase();
  for (const [k, role, base] of [["raw", hc.costGrid?.base, null], ["excess", hc.costGrid?.base, "naive"], ["excessCost2x", hc.costGrid?.["2x"], "naive"]]) {
    const p = s1[k], r = hc.roles?.[role], b = base && hc.roles?.[base];
    if (p == null) continue; // not run
    const next = `import the ${role} run's trade log and daily log (handover-check.json roles.${role}.capture) into a block of its own${base ? `, the ${base} run's into another,` : ""}, run check with their get_block_info, and ask get_sharpe_inference again on it`;
    if (p.seriesSource !== "dailyLog") refuse(`step1.${k} is not on the marked daily equity (seriesSource ${JSON.stringify(p.seriesSource ?? null)}): trade P&L spread over the days held overstates PSR and DSR; ${next}`);
    if (!r?.block || (b && !b.block)) refuse(`step1.${k}: handover-check.json has no verified block for the ${!r?.block ? role : base} run: ${next}`);
    if (p.blockId !== r.block || !same(p.strategy, r.label) || (b ? p.baselineBlockId !== b.block || !same(p.baselineStrategy, b.label) : p.baselineStrategy != null))
      refuse(`step1.${k} is "${p.strategy}" in ${p.blockId}${p.baselineStrategy ? ` over "${p.baselineStrategy}" in ${p.baselineBlockId}` : ""}, not the ${role} run "${r.label}" in ${r.block}${b ? ` over the ${base} run "${b.label}" in ${b.block}` : ""}: ${next}`);
    if (p.window?.from !== r.rangeStart || p.window?.through !== r.rangeEnd)
      refuse(`step1.${k} covers ${p.window?.from} to ${p.window?.through}, not the ${role} run's range ${r.rangeStart} to ${r.rangeEnd} (the C4 coverage): ask again with that coverage`);
    if (p.capitalBasis?.mode !== "fixed" || p.capitalBasis?.amount !== hc.startingFunds || p.grid !== "xnys")
      refuse(`step1.${k} is on capital ${JSON.stringify(p.capitalBasis ?? null)} and grid ${JSON.stringify(p.grid ?? null)}: ask again with capitalBasis {mode:"fixed", amount:${hc.startingFunds}} (the handover's returnBasis.startingFunds) and grid "xnys"`);
    if (tsv != null && !sameValue(p.trialSharpeVariance, tsv))
      refuse(`step1.${k} used trialSharpeVariance ${p.trialSharpeVariance ?? "default 1/T"}, the step-2 cells give ${tsv}: ask again passing it`);
  }
}

/** The frozen plan and the opened results (both commands): the plan sha256 the results were opened for. */
function inputs(a) {
  const start = readJson(at(a, "start.json"), "run dd-run-request.mjs check and start first");
  if (!start.started) refuse("the DD was not started: no grade");
  const planFile = at(a, "dd-plan.json"), plan = readJson(planFile, "run dd-run-request.mjs plan first");
  const intake = readJson(at(a, "intake.json"), "write the intake from templates/intake.json");
  const res = readJson(at(a, "dd-results.json"), "write the TradeBlocks answers from templates/dd-results.json");
  const planSha = sha256(planFile);
  // results opened the file after the plan (its sha256 and openedAt written by the script, not typed)
  if (!(typeof res.openedAt === "string" && Date.parse(res.openedAt) > 0))
    refuse(`dd-results.json was not opened by dd-run-request.mjs results (no openedAt): the plan sha256 is written when the results are opened, before the first DD number; move the file aside, run results, and add the answers to the opened file`);
  if (res.ddPlanSha256 !== planSha) refuse(`dd-results.json was written for another dd-plan.json (sha256 ${res.ddPlanSha256} != ${planSha}): the plan is frozen; restore it or start a new DD folder`);
  const rl = runListOf(a), own = [...(rl.earlier ?? []), ...rl.runs].filter((r) => rl.used?.includes(r.name));
  return { plan, intake, res, planSha, own };
}

const trialsText = (plan, cells, tsv) => `hurdle N ${plan.vendorTrials + cells} (${plan.vendorTrials} vendor trials + ${cells} grid cells), trialSharpeVariance ${tsv ?? "null (P1 uses 1/T)"}`;

/** N and the trial variance for the step-1 P1 calls, before step 1, writing nothing. */
function trials(a) {
  const { plan, res, own } = inputs(a), { cells, tsv } = gridOf(res.step2?.plateau ?? [], plan.reused ?? [], own, res.step2 ?? {});
  console.log(`ok: ${trialsText(plan, cells, tsv)}: pass both to the step-1 P1 calls (references/dd.md step 1), save step1, then grade; nothing written`);
}

function grade(a) {
  const { plan, intake, res, planSha, own } = inputs(a);
  if (!S["0"].trackRecordTypes.includes(intake.trackRecord)) refuse(`intake.json trackRecord ${JSON.stringify(intake.trackRecord ?? null)} is not one of ${S["0"].trackRecordTypes.join(", ")}: ask the user (unknown if they do not know)`);
  const hc = readJson(at(a, "handover-check.json"), "run dd-run-request.mjs check first");
  const plateau = res.step2?.plateau ?? [];
  const notRun = [...(hc.notRun ?? []), ...(res.notRun ?? [])], judged = plateau.flatMap((p) => withSource(p, plan.reused ?? [], notRun));
  const axes = Object.keys(plan.plateau?.neighbourhood ?? {});
  for (const p of plateau) if (!axes.includes(p.axis)) refuse(`step2.plateau axis ${JSON.stringify(p.axis ?? null)} is not in the frozen plan's neighbourhood (${axes.join(", ")}): save one verdict per plan axis`);
  const { cells, tsv, withoutSharpe } = gridOf(plateau, plan.reused ?? [], own, res.step2 ?? {});
  const s1 = res.step1 ?? {}, N = plan.vendorTrials + cells;
  p1Series(s1, hc, tsv);
  const dsrAt = (p1, what) => {
    if (!p1) return undefined;
    if (!Number.isFinite(p1.dsr?.[N])) refuse(`${what}: the P1 answer has no DSR at the hurdle N = ${N} (vendor trials ${plan.vendorTrials} + ${cells} grid cells): ask TradeBlocks again with ${N} in trials`);
    return p1.dsr[N];
  };
  const missingAxes = axes.filter((x) => !plateau.some((p) => p.axis === x));
  const sens = [];
  const labels = judged.map((p) => {
    const { label, sensitivity } = plateauOf(p, plan, own, plan.reused ?? [], notRun);
    sens.push(sensitivity);
    return label;
  }).filter((l) => l != null);
  const m = {
    psrExcess: s1.excess?.psr, dsrExcessAtHurdle: dsrAt(s1.excess, "step1.excess"), psrRaw: s1.raw?.psr,
    vendorCellLabel: labels.length ? labels.find((l) => l !== "plateau") ?? "plateau" : undefined,
    stressPeriodsInRecord: hc.triage?.C6?.metrics?.stressPeriodsInRecord,
  };
  const rejectReasons = [], report = [], caps = [];
  // step 5 runs only with a portfolio block; without an answer it is listed, whoever forgot it
  if (res.step5 == null && !listed(notRun, "portfolioFit"))
    notRun.push({ step: 5, item: "portfolioFit", reason: intake.portfolioBlock ? "no portfolio fit answer in dd-results.json step5" : "no portfolio block in the intake (step 5 runs only with one)" });
  for (const x of missingAxes) if (!listed(notRun, `plateau ${x}`))
    notRun.push({ step: 2, item: `plateau ${x}`, reason: `no plateau verdict for the plan neighbourhood axis ${x} (one optimizer run and optimum check per axis): grade A needs every axis` });
  // a plan filter without an is-this-filter-real verdict is not tested
  for (const f of plan.filters ?? []) if (!(res.step2?.filters ?? []).some((x) => canonical(x?.filter) === canonical(f)))
    notRun.push({ step: 2, item: `filter ${typeof f === "string" ? f : canonical(f)}`, reason: "no is-this-filter-real verdict in step2.filters for this filter of the plan (skill absent or not run): not tested" });
  const realistic = hc.roles?.[hc.costGrid?.base] ?? {};
  const { artifacts: fillArtifacts, share, settledExits, checkedEnough } = fillAudit(res.step3?.fillAudit, notRun, hc.costNetPl?.base, realistic);
  m.fillArtifactPlShare = share;
  step4(res.step4 ?? {}, notRun, report, realistic, hc.startingFunds);
  report.push(...settledExits);
  for (const [k, role] of Object.entries(hc.costGrid ?? {}))
    if (role && hc.costNetPl?.[k] == null) notRun.push({ step: 3, item: `cost ${k}`, reason: `net P/L of the triage's ${role} run not in its check-results.json netPl` });
  for (const step of ["1", "2"]) for (const r of S[step].rules) {
    const x = m[r.metric];
    if (x == null) {
      if (!listed(notRun, r.metric)) notRun.push({ step: +step, item: r.metric, reason: r.metric === "vendorCellLabel" ? "no plateau verdict on any plan axis (the plateau items say why)" : "no TradeBlocks answer in dd-results.json" });
      continue;
    }
    if (!OPS[r.op](x, r.value)) continue;
    if (r.outcome === "reject") rejectReasons.push(r.metric);
    else report.push(`${r.metric} ${x} ${r.op} ${r.value}`);
  }
  const cap = (id, reason) => caps.push({ id, reason });
  for (const c of S["6"].caps.filter((c) => c.metric)) { // an unknown stress count caps like none (fail closed)
    const x = m[c.metric];
    if (x == null) { notRun.push({ step: c.step, item: c.metric, reason: c.unknown }); cap(c.id, `${c.metric} unknown (${c.unknown})`); }
    else if (OPS[c.op](x, c.value)) cap(c.id, `${c.metric} ${x} ${c.op} ${c.value}`);
  }
  if (s1.excessCost2x == null && !listed(notRun, "dsrExcessAtHurdleCost2x"))
    notRun.push({ step: 1, item: "dsrExcessAtHurdleCost2x", reason: "no TradeBlocks answer for the cost_2x excess over naive (step1.excessCost2x): grade A needs it" });
  if (S["6"].caps.find((c) => c.id === "trackRecord").types.includes(intake.trackRecord)) cap("trackRecord", `track record ${intake.trackRecord}: A/B need an audited or paper-independent record`);
  for (const d of plan.deviations ?? []) if (d.touchesRule) cap("triageDeviation", `triage deviation ${d.check} (${d.reason}) touches the tested rule`);
  if (rejectReasons.length) cap("reject", `rejected on ${rejectReasons.join(", ")}`);
  const gradeA = {
    independentRecord: ["audited", "paper-independent"].includes(intake.trackRecord),
    oosAtLeastMinTrl: Number.isFinite(s1.excess?.minTrl) && Number.isFinite(s1.oosObservations) && s1.oosObservations >= s1.excess.minTrl,
    pairedC4: hc.triage?.C4?.outcome === "pass", // Lambo's paired test: CI low > 0, reliable interval, caller coverage
    dsrExcessAtHurdleCost2x: (dsrAt(s1.excessCost2x, "step1.excessCost2x") ?? 0) > 0.95,
    plateauVerdictPresent: axes.length > 0 && axes.every((x) => judged.some((p) => p.axis === x)) && labels.length === judged.length, // missing evidence keeps the grade at B or below (dd.md not-run rules)
    fillAudit: checkedEnough && !listed(notRun, "fillAudit"), // at least minCheckedShare of the sample was checked
  };
  const maxOf = (id) => S["6"].caps.find((c) => c.id === id).max;
  let g = Object.values(gradeA).every(Boolean) ? "A" : "B";
  for (const c of caps) g = worse(g, maxOf(c.id));
  const v = S["6"].verdicts[rejectReasons.length ? "reject" : g];
  const psrRawMin = S["1"].rules.find((r) => r.metric === "psrRaw").value;
  const naiveLine = rejectReasons.includes("psrExcess") && Number.isFinite(m.psrRaw) && m.psrRaw >= psrRawMin;
  const selectionLuck = rejectReasons.includes("dsrExcessAtHurdle") && !rejectReasons.includes("psrExcess");
  const C6 = hc.triage?.C6?.metrics ?? {};
  report.push(`worst stress loss (triage C6 worstStressLossInAvgMonths): ${C6.worstStressLossInAvgMonths ?? "not in the handover"} average months`);
  if (tsv != null) report.push(`trialSharpeVariance ${tsv} (daily, from the step-2 grid)`);
  for (const w of withoutSharpe) report.push(`${w.optimization} (${w.axis}): cell${w.cells.length > 1 ? "s" : ""} ${w.cells.join(", ")} without a Sharpe: counted in N, left out of the trial variance`);
  // step 1 neither saved nor listed not run by the agent (e.g. no get_sharpe_inference) is an interim grade
  const interim = s1.excess == null && !(res.notRun ?? []).some((n) => n.step === 1 && ["psrExcess", "dsrExcessAtHurdle"].includes(n.item));
  if (interim) report.push("interim: step 1 not saved; this grade is not logged (references/dd.md step 1)");
  // one item per step and name; the grade's own reason replaces an agent's item of the same name.
  // one item per plateau axis; an agent's "plateau <axis> (...)" joins the grade's item for that axis.
  const items = new Map();
  for (const x of notRun) {
    const ax = x.step === 2 && axes.find((a) => new RegExp(`^plateau ${a}\\b`).test(x.item ?? "")), key = ax ? `2 plateau ${ax}` : `${x.step} ${x.item}`, prev = items.get(key);
    items.set(key, ax ? { step: 2, item: `plateau ${ax}`, reason: prev && prev.reason !== x.reason ? `${x.reason}; ${prev.reason}` : x.reason } : x);
  }
  const out = {
    grade: g, ...(interim ? { interim: true } : {}), caps, rejectReasons, verdict: v.verdict, outcome: v.outcome, naiveLine, selectionLuck, hurdleTrials: N, metrics: m,
    step2Cells: { gridCells: cells, trialSharpeVariance: tsv, withoutSharpe }, gradeA, reported: report, fillArtifacts, plateauSensitivity: sens, forward: v.outcome === "incubating" ? forward(s1) : null, runs: runsOf(a, hc, plan), notRun: [...items.values()],
    ddPlanSha256: planSha, resultsSha256: sha256(at(a, "dd-results.json")),
  };
  if (out.runs.dd && !out.runs.usage) out.notRun.push({ step: 0, item: "ooDailyLimit", reason: "Option Omega get_usage_limits was not saved as oo-usage.json before the ok: the runs are not stated against the daily limit" });
  writeJson(at(a, "grade.json"), out);
  writeFileSync(at(a, "report.md"), render(out, { plan, intake, res, hc }));
  console.log(`ok: grade ${g}, ${v.verdict} / ${v.outcome}${rejectReasons.length ? ` (${rejectReasons.join(", ")})` : ""}; ${trialsText(plan, cells, tsv)}: the step-1 P1 calls take both; ${out.notRun.length} item(s) not run; report.md written${interim ? "; interim (step 1 not saved): log refuses it" : ""}`);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const listed = (notRun, item) => notRun.some((n) => n.item === item);

/** audit_fills draws the sample inside the quote range, applies the artifact rule per leg
 *  and names the settled leg; the grade checks the head, reads its per-trade artifacts and counts, lists the rest. */
function fillAudit(fa, notRun, netPl, role) {
  const none = { artifacts: [], share: 0, settledExits: [], checkedEnough: false };
  if (fa == null) { if (!listed(notRun, "fillAudit")) notRun.push({ step: 3, item: "fillAudit", reason: "no fill audit in dd-results.json" }); return none; }
  // the audit is of the realistic role block, with the sample rule, tolerance and artifact rule of thresholds.json step 3.
  const F = S["3"].fillAudit, rule = { seed: F.seed, random: F.random, worstDays: F.worstDays, bestDays: F.bestDays }, art = { widthOverMid: F.artifact.widthOverMid, midJump: F.artifact.midJump };
  if (fa.blockId !== role.block || (fa.strategy ?? "").toLowerCase() !== (role.label ?? "").toLowerCase()
    || canonical(fa.sampleRule) !== canonical(rule) || fa.tolerancePerShare !== F.tolerancePerShare || canonical(fa.artifactThresholds) !== canonical(art))
    refuse(`step3.fillAudit is "${fa.strategy}" in ${fa.blockId} with sampleRule ${JSON.stringify(fa.sampleRule ?? null)}, tolerancePerShare ${fa.tolerancePerShare} and artifactThresholds ${JSON.stringify(fa.artifactThresholds ?? null)}: call audit_fills again on the realistic role block ${role.block} ("${role.label}") with seed, random, worstDays, bestDays ${JSON.stringify(rule)}, tolerancePerShare ${F.tolerancePerShare} and artifact ${JSON.stringify(art)} from thresholds.json step 3, and save its head and sample fields (references/dd.md step 3)`);
  // audit_fills with no quotes for the underlying or the dates: quoteRange null, an empty sample and its reason
  if (fa.quoteRange === null && (fa.counts?.sampled === 0 || (Array.isArray(fa.sample) && !fa.sample.length))) {
    if (!listed(notRun, "fillAudit")) notRun.push({ step: 3, item: "fillAudit", reason: `the fill audit found no quotes: ${fa.notRunReason ?? "no reason given"}` });
    return none;
  }
  const q = fa.quoteRange ?? {}, total = fa.tradesInRecord, inside = fa.tradesInQuoteRange, c = fa.counts ?? {};
  if (!ISO.test(q.from ?? "") || !ISO.test(q.through ?? "") || q.from > q.through) refuse("step3.fillAudit.quoteRange needs from and through (YYYY-MM-DD): the first and last quote date of the underlying");
  if (!Number.isInteger(total) || !Number.isInteger(inside) || inside < 0 || inside > total) refuse("step3.fillAudit needs tradesInRecord and tradesInQuoteRange (integers, inside <= record)");
  const parts = F.quotePartitions?.[fa.underlying] ?? [fa.underlying];
  if (typeof fa.underlying !== "string" || JSON.stringify(fa.quotePartitions) !== JSON.stringify(parts))
    refuse(`step3.fillAudit needs underlying and quotePartitions ${JSON.stringify(parts)} (thresholds.json step 3 fillAudit.quotePartitions, else the underlying): read the quotes of every one`);
  // the flags live in each trade's `artifacts`; the tool's count shows that none was dropped in the copy.
  // `artifacts` = only the flagged trades (no sample rows retyped); a whole saved answer keeps `sample`.
  const sample = Array.isArray(fa.sample) ? fa.sample : null, flagged = sample ? sample.filter((t) => t.artifacts?.length) : Array.isArray(fa.artifacts) ? fa.artifacts : null;
  if (!["sampled", "quoted", "notQuoted", "artifacts"].every((k) => Number.isInteger(c[k])) || !flagged || (sample && c.sampled !== sample.length)
    || c.artifacts !== flagged.length || !flagged.every((t) => t.artifacts?.length))
    refuse(`step3.fillAudit counts.sampled ${c.sampled}, counts.artifacts ${c.artifacts} but ${sample ? `${sample.length} sampled trades, ` : ""}${flagged ? `${flagged.length} with artifacts` : "no artifacts list"}: copy counts and, as \`artifacts\`, every sample trade whose artifacts list is not empty, as audit_fills answered (references/dd.md step 3)`);
  // page 1 names each flagged fill with its trade's share of the run's net P/L (the triage's base cost level)
  const net = Number.isFinite(netPl) ? netPl : null, artifacts = flagged.flatMap((t) => t.artifacts.map((x) => ({ dateOpened: t.dateOpened, dateClosed: t.dateClosed, timeOpened: t.timeOpened ?? null,
    at: x.at, leg: x.leg, why: [].concat(x.why ?? []).map((w) => `${x.leg} ${w}`), pl: Number.isFinite(t.pl) ? t.pl : null, plShare: Number.isFinite(t.pl) && net ? t.pl / net : null, netPl: net })));
  // at an exit at expiry the expiring leg settles (no quote); the report names it and its value
  const settledExits = !sample ? (c.settledExits ? [`fill audit: ${c.settledExits} sampled exit(s) at expiry with a settled leg; audited the other legs' sale only`] : []) : sample.filter((t) => t.settledAtExit?.leg).map((t) => `fill audit ${t.dateOpened} to ${t.dateClosed}: exit at expiry, ${t.settledAtExit.leg} settled${Number.isFinite(t.settledAtExit.value) ? ` at ${t.settledAtExit.value}; audited the other legs' sale only` : " at an unknown value; the other legs' quote checked, their sale not compared"}`);
  const checkedEnough = c.sampled > 0 && c.quoted / c.sampled >= F.minCheckedShare;
  if (!c.sampled) notRun.push({ step: 3, item: "fillAudit", reason: `the fill audit checked no trade (${inside} of ${total} trades inside the quote range ${q.from} to ${q.through}): not run` });
  else if (!c.quoted) notRun.push({ step: 3, item: "fillAudit", reason: `no sampled trade has a quote for every leg at entry and exit (${c.notQuoted} of ${c.sampled}): the fill audit checked nothing` });
  else if (c.notQuoted) notRun.push({ step: 3, item: "fillAuditNoLegQuotes", reason: `${c.notQuoted} of ${c.sampled} sampled trades not checked (a leg without a quote at entry or exit, or every leg settled at expiry)${checkedEnough ? "" : `: only ${(100 * c.quoted / c.sampled).toFixed(1)}% checked, grade A needs at least ${100 * F.minCheckedShare}%`}` });
  if (total > inside)
    notRun.push({ step: 3, item: "fillAuditNotChecked", reason: `${total - inside} of ${total} trades (${(100 * (total - inside) / total).toFixed(1)}%) lie outside the quote range ${q.from} to ${q.through}: not checked` });
  return { artifacts, share: artifactShare(flagged, netPl), settledExits, checkedEnough };
}

/** each step-4 answer is a compact summary with exactly the fields thresholds.json step 4 names. */
function step4(s4, notRun, report, role, capital) {
  for (const [key, { tool, fields, window }] of Object.entries(S["4"].summaries)) {
    const x = s4[key];
    if (x == null) { if (!listed(notRun, key)) notRun.push({ step: 4, item: key, reason: `no ${tool} summary in dd-results.json step4.${key}` }); continue; }
    const names = Object.keys(fields), extra = Object.keys(x).filter((k) => !names.includes(k));
    if (extra.length) refuse(`step4.${key} has fields outside its summary (${extra.join(", ")}): save only ${names.join(", ")} (thresholds.json step 4 names where each is in the ${tool} answer)`);
    const outside = window ? barWindow(key, x.window, role, report) : null;
    // one regime item, its unmatched trades and the part of the record outside the bar window together
    const unmatched = key === "regime" && Number.isInteger(x.tradesTotal) && Number.isInteger(x.tradesMatched) && x.tradesMatched < x.tradesTotal
      ? `${x.tradesTotal - x.tradesMatched} of ${x.tradesTotal} trades unmatched (no underlying or VIX daily bar on the trade's date)` : null;
    if (outside || unmatched) notRun.push({ step: 4, item: `${key} partial`, reason: [outside, unmatched].filter(Boolean).join("; ") });
    if (key === "monteCarlo" && (x.resampleMethod !== S["4"].monteCarlo.resampleMethod || x.initialCapital !== capital))
      refuse(`step4.monteCarlo ran on ${JSON.stringify(x.resampleMethod)} with initial capital ${x.initialCapital}: run run_monte_carlo again with resampleMethod "${S["4"].monteCarlo.resampleMethod}" and initialCapital ${capital} (the marked daily log on the step-1 fixed capital)`);
    if (key === "monteCarlo") report.push(`monteCarlo basis: marked-daily (daily-log P/L over the prior day's net liquidity, stationary blocks), start capital ${capital}; not the step-1 fixed-capital return`);
    if (key === "greeks") greeksShare(x, notRun, report);
  }
}

/** a partial Greeks decomposition reports its share; below thresholds.json step 4 greeks.minDecomposedShare it is not run. */
function greeksShare(x, notRun, report) {
  const min = S["4"].greeks.minDecomposedShare, share = x.tradesTotal > 0 && Number.isInteger(x.tradesDecomposed) ? x.tradesDecomposed / x.tradesTotal : null;
  const text = `${x.tradesDecomposed} of ${x.tradesTotal} trades decomposed (${share == null ? "share unknown" : `${(100 * share).toFixed(1)}%`})`;
  report.push(`greeks: ${text}`);
  if (share == null || share < min) notRun.push({ step: 4, item: "greeks partial", reason: `${text}, below ${100 * min}%: the attribution does not describe the record (legs without quotes, references/dd.md step 4)` });
}

/** The flagged trades' |P/L| summed (nothing cancels) as a share of the realistic run's
 *  net P/L; 0 when none is flagged, null when the net P/L is unknown or not positive (caps like a share over the line). */
function artifactShare(trades, netPl) {
  if (!trades.length) return 0;
  return Number.isFinite(netPl) && netPl > 0 && trades.every((t) => Number.isFinite(t.pl)) ? trades.reduce((s, t) => s + Math.abs(t.pl), 0) / netPl : null;
}

/** alpha and regime run on the window with underlying daily bars; the report names it, the
 *  rest of the record is listed not run. */
function barWindow(key, w, role, report) {
  const { rangeStart: a, rangeEnd: b } = role;
  if (!ISO.test(w?.from ?? "") || !ISO.test(w?.through ?? "") || w.from > w.through || (a && w.from < a) || (b && w.through > b))
    refuse(`step4.${key}.window ${JSON.stringify(w ?? null)} needs from and through inside the record ${a} to ${b}: the first and last session with an underlying daily bar (references/dd.md step 4)`);
  const day = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  const parts = [a && w.from > a && `${a} to ${day(w.from, -1)}`, b && w.through < b && `${day(w.through, 1)} to ${b}`].filter(Boolean);
  report.push(`${key} on the window ${w.from} to ${w.through} (record ${a} to ${b})`);
  return parts.length ? `${parts.join(" and ")}: no daily return of the underlying in TradeBlocks (no bar, or no close the session before), so ${key} ran on ${w.from} to ${w.through} only` : null;
}

/** an incubating outcome names its pre-registered forward hurdle and where the forward ledger goes. */
function forward(s1) {
  const F = S["6"].forward, rule = S["1"].rules.find((r) => r.metric === F.metric && r.outcome === "reject");
  const n = s1.excess?.[F.sessions];
  return { metric: F.metric, pass: `>= ${rule.value}`, afterSessions: Number.isFinite(n) ? n : null, ledger: F.ledger,
    text: `forward hurdle (pre-registered): ${F.metric} of the forward record's excess over naive >= ${rule.value} after ${Number.isFinite(n) ? `${Math.ceil(n)} sessions (MinTRL of the excess)` : "MinTRL sessions (unknown: step 1 not run)"}; forward ledger: ${F.ledger} in the DD folder` };
}

/** runs per skill (the triage's roles, the DD's used runs over every list) against the day's Option Omega limits. */
function runsOf(a, hc, plan) {
  const rl = runListOf(a), all = [...(rl.earlier ?? []), ...rl.runs], used = all.filter((r) => rl.used?.includes(r.name));
  const kinds = (xs) => Object.entries(xs.reduce((o, r) => ({ ...o, [r.kind]: (o[r.kind] ?? 0) + 1 }), {})).map(([k, n]) => `${n} ${k}`).join(", ") || "none";
  return { triage: hc.triageRuns ?? null, dd: used.length, ddByKind: kinds(used), listed: all.map((r) => ({ name: r.name, kind: r.kind, used: rl.used?.includes(r.name) ?? false })), usage: rl.usage ?? null,
    reused: plan.reused ?? [] }; // an earlier DD's runs this DD rests on, counted apart
}

const runListOf = (a) => existsSync(at(a, "run-list.json")) ? readJson(at(a, "run-list.json")) : { runs: [], earlier: [], used: [] };
const bullets = (xs, f) => xs.length ? xs.map((x) => `- ${f(x)}`).join("\n") : "- none";
const kv = (o) => o == null ? "- not run" : Object.entries(o).map(([k, x]) => `- ${k}: ${typeof x === "object" ? JSON.stringify(x) : x}`).join("\n") || "- none";

function runsText(r) {
  const u = r.usage, lim = (k) => `${u[k].used} of ${u[k].dailyLimit} ${k} used today before the ok`;
  return [`- triage (reused, never rerun): ${r.triage ?? "?"} backtests`, `- this DD: ${r.dd} run(s) used (${r.ddByKind})`,
    `- reused from earlier DDs: ${r.reused.length}${r.reused.length ? ` (${r.reused.map((x) => `${x.name}, ${x.kind} ${x.id ?? "(no optimum-check record)"} from ${x.sourceDd}`).join("; ")})` : ""}`,
    `- Option Omega daily limit: ${u ? `${lim("backtests")}, ${lim("optimizations")}` : "not read (no oo-usage.json before the ok)"}`,
    ...r.listed.map((x) => `- ${x.name} (${x.kind})${x.used ? "" : ", not run"}`)].join("\n");
}

/** the DSR of the excess at each trial count asked and TradeBlocks' break-even N, on page 1. */
function dsrLine(e, N) {
  if (!e?.dsr || typeof e.dsr !== "object") return "";
  const ks = Object.keys(e.dsr).map(Number).sort((x, y) => x - y), b = e.breakEvenTrials, num = (x) => Number.isFinite(x) ? x.toPrecision(3) : "?";
  const be = !Number.isInteger(b) ? "unknown (no breakEvenTrials in the answer)" : e.breakEvenTrialsCapped ? `>= ${b} (TradeBlocks' cap)` : `${b}: from ${b + 1} trial${b ? "s" : ""} on the DSR is ${S["1"].rules.find((r) => r.metric === "dsrExcessAtHurdle").value} or less`;
  return `**DSR of the excess over naive by trials:** ${ks.map((k) => `${num(e.dsr[k])} at ${k}${k === N ? " (N)" : ""}`).join(" · ")}; break-even N ${be}`;
}

/** step-4 fields in thresholds.json step 4 units shown on one scale, in percent. */
const UNITS = S["4"].units ?? {};
const step4Text = (s4) => s4 == null ? "- not run" : Object.entries(s4).map(([k, x]) => x == null ? `- ${k}: not run` : `- ${k}: ${Object.entries(x).map(([f, v]) => {
  const u = UNITS[k]?.[f];
  return `${f}: ${Number.isFinite(v) && u === "fraction" ? `${(100 * v).toFixed(2)} %` : Number.isFinite(v) && u === "percent" ? `${v.toFixed(2)} %` : typeof v === "object" ? JSON.stringify(v) : v}`;
}).join(", ")}`).join("\n") || "- none";

function render(g, { plan, intake, res, hc }) {
  const fill = {
    verdict: g.verdict, outcome: g.outcome, grade: g.grade, interim: g.interim ? ", interim (step 1 not saved, not logged)" : "", hurdle: g.hurdleTrials, trackRecord: intake.trackRecord,
    naiveLine: g.naiveLine ? NAIVE_INDEX_LINE : g.selectionLuck ? luckLine(g.hurdleTrials, g.metrics.dsrExcessAtHurdle) : "",
    forward: g.forward ? g.forward.text : "",
    dsrLine: dsrLine(res.step1?.excess, g.hurdleTrials),
    sensitivity: bullets(g.plateauSensitivity, (x) => x.notComputed ? `${x.axis}: ${x.label} at the plan tolerance ${plan.plateau.tolerance} (pattern ${x.pattern}): sensitivity not computed (${x.notComputed})`
      : `${x.axis}: ${x.at.map((t, k) => `${t.label} at ${k ? "" : "the plan tolerance "}${t.tolerance} (${k || x.pattern === "stable" ? "" : `pattern ${x.pattern}; `}region ${t.region.join(" to ")})`).join("; ")}: ${x.flipsAt.length ? `the verdict flips at ${x.flipsAt.join(", ")}` : "no flip"}${x.note ? `; ${x.note}` : ""}`),
    artifacts: g.fillArtifacts.length ? bullets(g.fillArtifacts, (x) => `${x.dateOpened} to ${x.dateClosed} at ${x.at}, P/L ${x.pl ?? "unknown"}${x.plShare != null ? ` = ${(100 * x.plShare).toFixed(1)}% of the run's net P/L ${x.netPl.toFixed(2)}` : ", share unknown (no net P/L of the run in the triage)"}: ${x.why.join("; ")}`) : "- none flagged",
    deviations: bullets(plan.deviations ?? [], (d) => `${d.check}: ${d.reason}${d.touchesRule ? " (touches the tested rule: grade at most C)" : " (side issue: no cap)"}`),
    caps: bullets(g.caps, (c) => `${c.id}: ${c.reason}`),
    rejectReasons: bullets(g.rejectReasons, (r) => `${r} = ${JSON.stringify(g.metrics[r])}`),
    notRun: bullets(g.notRun, (n) => `step ${n.step} ${n.item}: ${n.reason}`),
    metrics: kv(Object.fromEntries(Object.entries(g.metrics).map(([k, x]) => [k, x ?? `not run (${g.notRun.find((n) => n.item === k)?.reason ?? "no answer"})`]))), gradeA: kv(g.gradeA), reported: bullets(g.reported, (x) => x),
    step1: kv(res.step1), step2: kv(res.step2), step3: kv(res.step3?.fillAudit && (({ sample, ...counts }) => counts)(res.step3.fillAudit)), /* counts, not the sample */ step4: step4Text(res.step4), step5: kv(res.step5),
    costGrid: kv(Object.fromEntries(Object.entries(hc.costGrid ?? {}).map(([k, role]) => [k, role ? `${role}, net P/L ${hc.costNetPl?.[k] ?? "not read"}` : "no triage run"]))),
    triage: kv(Object.fromEntries(Object.entries(hc.triage ?? {}).map(([id, c]) => [id, c ? { outcome: c.outcome, ...c.metrics } : "not in the handover"]))), runs: runsText(g.runs),
    plan: kv({ vendorTrials: plan.vendorTrials, vendorTrialsAssumed: plan.vendorTrialsAssumed, plateau: plan.plateau, filters: plan.filters }),
    ddPlanSha256: g.ddPlanSha256, handoverSha256: hc.handoverSha256 ?? "",
  };
  const t = readFileSync(join(SKILL, "templates", "report.md"), "utf8");
  return t.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in fill)) refuse(`templates/report.md uses {{${k}}}, which the grade does not fill`);
    return String(fill[k]);
  });
}

function log(a) {
  const planFile = at(a, "dd-plan.json"), resFile = at(a, "dd-results.json");
  const g = readJson(at(a, "grade.json"), "run grade first");
  const res = readJson(resFile, "run grade first");
  const planSha = sha256(planFile);
  if (res.ddPlanSha256 !== planSha || g.ddPlanSha256 !== planSha)
    refuse(`dd-plan.json changed after the DD results (sha256 ${planSha}, results were for ${res.ddPlanSha256}): the plan is frozen; restore it, or run a new DD with a new plan`);
  if (g.resultsSha256 !== sha256(resFile)) refuse("dd-results.json changed after the grade: run grade again");
  if (g.interim) refuse("grade.json is interim: step 1 is not saved. Ask get_sharpe_inference with the N and trialSharpeVariance that dd-grade.mjs trials prints, save step1 and grade again; when TradeBlocks has no get_sharpe_inference, list psrExcess in dd-results.json notRun with that reason and grade again");
  const hc = readJson(at(a, "handover-check.json"), "run check first");
  let log = hc.verdictLog; // the log check verified
  if (!log) refuse("handover-check.json names no verdict log: run dd-run-request.mjs check again");
  if (a["verdict-log"] && resolve(a["verdict-log"]) !== log) refuse(`--verdict-log ${a["verdict-log"]} is not the triage's verdict log check read (${log}): leave the option out; a test DD passes --test`);
  // a test DD copies the triage's log into its folder and logs there, never into the real log
  if (a.test) { copyFileSync(log, at(a, "verdict-log.test.jsonl")); log = at(a, "verdict-log.test.jsonl"); }
  const text = existsSync(log) ? readFileSync(log, "utf8") : "", prior = text.split("\n").filter(Boolean);
  if (prior.some((l) => { try { const x = JSON.parse(l); return x.stage === "dd" && x.ddPlanSha256 === planSha; } catch { return false; } }))
    refuse(`the verdict log already has the DD line for this dd-plan.json (${planSha.slice(0, 12)})`);
  const { ddPlanSha256, ...results } = res;
  const line = {
    stage: "dd", handoverSha256: hc.handoverSha256, ddPlanSha256: planSha, grade: g.grade, verdict: g.verdict,
    ...(a.test ? { test: true } : {}), outcome: g.outcome, caps: g.caps.map((c) => c.id), rejectReasons: g.rejectReasons, results,
    ooRuns: runListOf(a).used ?? [], ooRunsReused: readJson(planFile).reused ?? [], createdAt: new Date().toISOString(),
  };
  appendFileSync(log, (text && !text.endsWith("\n") ? "\n" : "") + JSON.stringify(line) + "\n"); // never glue onto the last line
  console.log(`ok: DD line appended to ${log} (grade ${g.grade}, ${g.outcome})`);
}

const COMMANDS = { grade: [grade, ["dd-folder"]], trials: [trials, ["dd-folder"]], log: [log, ["dd-folder"]] };
const [cmd, ...rest] = process.argv.slice(2);
if (!COMMANDS[cmd]) refuse("usage: dd-grade.mjs grade|trials|log ... (see the header)");
COMMANDS[cmd][0](args(NAME, rest, COMMANDS[cmd][1]));
