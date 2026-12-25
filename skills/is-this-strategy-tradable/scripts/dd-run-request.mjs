#!/usr/bin/env node
// Start rule, plan freeze and run gate of is-this-strategy-tradable (DD step 0). Never calls Option Omega or
// TradeBlocks: the agent saves what the tools answer, and runs an OO backtest or optimization only after `may-run`
// exits 0 for that run's name.
//
//   check   --run-folder R --dd-folder D [--verdict-log L]   handover.json is lambo-handover/1, its sha256 is in a line of
//           the verdict log (without L: the one .jsonl file in R or a folder above it, up to 3 levels, holding it), D/tb-block.json (TradeBlocks get_block_info of the handover's block) holds the block and
//           every role's label, D/<role>.tb-block.json (get_block_info of each step-1 role block) holds that role's run
//           only, with its daily log -> D/handover-check.json (roles with their verified block, cost grid with the
//           triage's net P/L per level from R/check-results.json, the triage checks C4/C6/C7 the DD reuses, the verdict
//           log, items not run for a missing role)
//   start   --dd-folder D [--ok "<user's words>"]   continue -> started; unclear -> started only with an ok naming every
//           deviation's check id; reject -> refused (with the naive line when the triage gave one) -> D/start.json
//   plan    --dd-folder D --from P   P + the deviations + vendorTrials from D/intake.json -> D/dd-plan.json; reused
//           optimizations {name, kind, sourceDd} get their id and record from the source DD; refused once
//           D/dd-results.json exists or a listed run ran
//   runs    --dd-folder D --from L   L = [{name, kind, settingsFile, axes?}] -> D/run-list.json, unapproved, an
//           optimization's ranges = the plan neighbourhood of its one axis; the runs an earlier list used stay counted
//           (budget, used); refused once D/dd-results.json exists
//   approve --dd-folder D --ok "<user's words>"   the one ok for the whole run list; with D/oo-usage.json (Option
//           Omega get_usage_limits as answered before the ok) it refuses a list over what is left today
//   may-run --dd-folder D --name N   exit 0 only when started, planned, approved and N is in the list
//   results --dd-folder D   opens D/dd-results.json from the template with the plan's sha256 and openedAt, after the plan
//           and an approved run list (if any); from then the plan and the run list are frozen
// Errors: "dd-run-request: REFUSED: <why and the next step>", exit 1.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { SKILL, THRESHOLDS, args, refuse as refuseWith, readJson as read, writeJson, sha256, canonical, hashOf, AXIS_UNIT, axisNum, intakeError, sourceRecord, sourceCells } from "./dd-lib.mjs";

const NAME = "dd-run-request";
const refuse = (why) => refuseWith(NAME, why);
const readJson = (file, hint) => read(NAME, file, hint);
const SCHEMA = "lambo-handover/1";
const TRIAGE_ROLES = ["author", "author_base", "naive", "cost_2x", "stop_tight", "stop_wide"];
const COST_FIELDS = ["entrySlippage", "exitSlippage", "stopLossSlippage", "openingFees", "closingFees"];
// The DD's own sentence, worded like the triage's gate hint.
const NAIVE_LINE = "The triage found that the naive version made money and that this strategy did not beat it.";
const NO_NAIVE = "no naive run in the handover: the excess over naive needs it, and the DD never reruns a triage run";
// Plan axes -> the author_base settings values that are the author cell (legs' DTEs, take profits, stops, entry time).
const AXES = {
  dte: (s) => (s.legs ?? []).map((l) => l.daysToExpiration),
  profitTarget: (s) => (s.exitConditions ?? []).map((x) => x.maxProfit),
  stop: (s) => (s.exitConditions ?? []).map((x) => x.maxLoss),
  entryTime: (s) => [s.entryTime],
};
const BUDGET = THRESHOLDS.budget;
const LIMITS = { backtest: BUDGET.backtests, optimization: BUDGET.optimizations, scratch: BUDGET.optimumRealScratchRuns };
const OO_LIMIT = { backtest: "backtests", scratch: "backtests", optimization: "optimizations" }; // get_usage_limits keys
const START = THRESHOLDS.steps["0"].deviationTouchesRule;

const at = (a, file) => join(a["dd-folder"], file);
const started = (a) => {
  const s = existsSync(at(a, "start.json")) ? readJson(at(a, "start.json")) : null;
  if (!s?.started) refuse(`the DD is not started (${at(a, "start.json")}): run check and start first`);
  return s;
};

function check(a) {
  const run = resolve(a["run-folder"]), hf = join(run, "handover.json");
  const h = readJson(hf, "the DD starts from a triage run folder with handover.json; run the triage first");
  if (h.schemaVersion !== SCHEMA)
    refuse(`handover.json schema ${JSON.stringify(h.schemaVersion ?? null)} is not ${SCHEMA}: this version reads ${SCHEMA} only; update the skill before using a newer triage`);
  const sha = sha256(hf), log = a["verdict-log"] ?? findLog(run, sha);
  if (!existsSync(log)) refuse(`verdict log ${log} not found: pass the triage's verdict log`);
  if (!holds(log, sha))
    refuse(`the sha256 of handover.json (${sha}) is in no line of the verdict log ${log}: the handover changed after the triage or belongs to another log; rerun the triage's verdict step`);
  if (!h.runs?.author) refuse("the handover has no author run: nothing to test");
  const block = readJson(at(a, "tb-block.json"), `save TradeBlocks get_block_info for block "${h.block}" there first`);
  if (block.error || block.blockId !== h.block)
    refuse(`TradeBlocks has no block "${h.block}" (tb-block.json: ${block.error ?? `block ${block.blockId}`}): connect the TradeBlocks server that holds the triage's block`);
  const names = new Set((block.strategies ?? []).map((s) => typeof s === "string" ? s : s.name)); // TradeBlocks answers plain names
  const realistic = h.runs.author.realistic;
  const costGrid = { 0: realistic ? null : "author", base: h.runs.author_base ? "author_base" : realistic ? "author" : null, "2x": h.runs.cost_2x ? "cost_2x" : null };
  const p1Roles = [costGrid.base, h.runs.naive && "naive", costGrid["2x"]].filter(Boolean);
  const roles = {}, noCapture = {};
  for (const [role, r] of Object.entries(h.runs)) {
    if (!names.has(r.label)) refuse(`the ${role} run's label "${r.label}" is not a strategy in block "${h.block}": the block is not the triage's, or it was changed`);
    if (!existsSync(join(run, r.settingsFile ?? ""))) refuse(`the ${role} run's settings file ${r.settingsFile} is missing in ${run}`);
    const { capture, missing } = captureOf(role, r);
    if (missing) noCapture[role] = missing;
    roles[role] = { label: r.label, settingsFile: r.settingsFile, rangeStart: r.rangeStart ?? null, rangeEnd: r.rangeEnd ?? null, capture,
      block: capture && p1Roles.includes(role) ? roleBlock(a, role, r, capture) : null };
  }
  const notRun = [];
  if (!costGrid[0]) notRun.push({ step: 3, item: "cost0", reason: "the author run has costs, so the triage has no cost-0 run; list one as a new DD backtest if the analysis needs it" });
  if (!costGrid.base) notRun.push({ step: 3, item: "costBase", reason: "no author_base run in the handover, and the DD never reruns a triage run" });
  if (!costGrid["2x"]) notRun.push({ step: 3, item: "cost2x", reason: "no cost_2x run in the handover, and the DD never reruns a triage run" });
  if (!h.runs.naive) for (const item of ["psrExcess", "dsrExcessAtHurdle", "breakEvenTrials"]) notRun.push({ step: 1, item, reason: NO_NAIVE });
  if (!costGrid["2x"]) notRun.push({ step: 1, item: "dsrExcessAtHurdleCost2x", reason: "no cost_2x run in the handover: grade A needs the DSR of its excess over naive" });
  for (const role of p1Roles) if (!roles[role].capture)
    notRun.push({ step: 1, item: `p1 ${role}`, reason: `no daily log of the ${role} run (${noCapture[role]}): its P1 items are not run` });
  // The DD reads Lambo's results and computes nothing twice: paired test C4, stress periods C6, cost grid C7 + netPl.
  const cr = existsSync(join(run, "check-results.json")) ? readJson(join(run, "check-results.json")) : {};
  const costNetPl = Object.fromEntries(Object.entries(costGrid).map(([k, role]) => [k, role ? cr.netPl?.[role] ?? null : null]));
  const triage = Object.fromEntries(["C4", "C6", "C7"].map((id) => [id, h.checks?.[id] ?? null]));
  writeJson(at(a, "handover-check.json"), {
    handoverSha256: sha, runFolder: run, block: h.block, verdict: h.verdict, deviations: h.deviations ?? {},
    roles, costGrid, costNetPl, triage, notRun, verdictLog: resolve(log), startingFunds: h.returnBasis?.startingFunds ?? null,
    triageRuns: Object.keys(h.runs).length,
  });
  console.log(`ok: handover ${sha.slice(0, 12)} (${h.verdict?.value}), block ${h.block}, roles ${Object.keys(roles).join(", ")}; ${notRun.length} item(s) not run`);
  const lost = p1Roles.filter((role) => noCapture[role]);
  if (lost.length) console.log(`WARNING: no step-1 statistics for ${lost.map((role) => `${role} (${noCapture[role]})`).join("; ")}. Tell the user; when the captures are kept elsewhere, set XDG_DATA_HOME as for oo-capture and run check again`);
}

/** The role's verified oo-capture (by the handover's capture id): its trade log and daily log, which P1 needs, or why there is none. */
function captureOf(role, r) {
  if (typeof r.captureId !== "string" || !/^[\w-]+$/.test(r.captureId)) return { capture: null, missing: `the handover names no capture id for the ${role} run` };
  const dir = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "tradeblocks", "oo-captures", r.captureId);
  if (!existsSync(join(dir, "verification.json"))) return { capture: null, missing: `no verified capture in ${dir}` };
  const csvPath = join(dir, "tradelog.csv"), dailyLogPath = join(dir, "dailylog.csv");
  if (!existsSync(csvPath) || !existsSync(dailyLogPath)) return { capture: null, missing: `the capture ${dir} has no daily log` };
  return { capture: { csvPath, dailyLogPath, trades: readJson(join(dir, "verification.json")).trades ?? null }, missing: null };
}

const holds = (log, sha) => readFileSync(log, "utf8").split("\n").filter(Boolean).some((l) => { try { return JSON.parse(l).handoverSha256 === sha; } catch { return false; } });

/** the triage's verdict log is the one .jsonl file in the run folder or a folder above it (up to 3 levels:
 *  Lambo keeps runs/<run>/ beside its log) with a line holding the handover's sha256. */
function findLog(run, sha) {
  const found = [];
  for (let d = run, i = 0; i <= 3 && d !== dirname(d); d = dirname(d), i++)
    for (const f of readdirSync(d)) if (f.endsWith(".jsonl") && holds(join(d, f), sha)) found.push(join(d, f));
  if (found.length !== 1)
    refuse(`${found.length ? `${found.length} verdict logs hold the handover sha256 (${found.join(", ")})` : `no .jsonl file in ${run} or up to 3 folders above it holds the handover sha256 ${sha}`}: pass --verdict-log with the triage's verdict log (the triage's config names it)`);
  return found[0];
}

/** A step-1 role block (D/<role>.tb-block.json, get_block_info as TradeBlocks answers it) must hold that run only, with
 *  its daily log, its trade count and dates inside its range: else P1 would grade another series. */
function roleBlock(a, role, r, capture) {
  const f = at(a, `${role}.tb-block.json`);
  const next = `import it with import_csv (csvPath ${capture.csvPath}, dailyLogPath ${capture.dailyLogPath}, a blockName of its own), save get_block_info of that block as ${f}, and run check again`;
  const b = readJson(f, `the ${role} run needs a block of its own for P1: ${next}`);
  const names = (b.strategies ?? []).map((s) => typeof s === "string" ? s : s.name);
  const why = b.error ? `TradeBlocks: ${b.error}`
    : names.length !== 1 || names[0] !== r.label ? `it holds ${JSON.stringify(names)}, not the ${role} run "${r.label}" alone`
    : !(b.dailyLogCount > 0) ? "it has no daily log"
    : capture.trades != null && b.tradeCount !== capture.trades ? `it has ${b.tradeCount} trades, the ${role} capture ${capture.trades}`
    : !(b.dateRange?.start >= r.rangeStart && b.dateRange?.end <= r.rangeEnd) ? `its trades run ${b.dateRange?.start} to ${b.dateRange?.end}, outside the run's range ${r.rangeStart} to ${r.rangeEnd}`
    : null;
  if (why) refuse(`the ${role} role block ${b.blockId ?? "?"} (${f}) is not the ${role} run: ${why}; ${next}`);
  return b.blockId;
}

/** Deviations of an unclear triage: every capping check, plus C1 for assumed core fields. */
function deviationsOf(hc) {
  const caps = hc.deviations.capReasons ?? [], assumed = hc.deviations.assumedCoreFields ?? [];
  const ids = [...new Set([...caps.map((c) => c.id), ...(assumed.length ? ["C1"] : [])])];
  return ids.map((id) => {
    const reasons = caps.filter((c) => c.id === id).map((c) => c.reason);
    if (id === "C1" && assumed.length) reasons.push(`assumed core fields: ${assumed.join(", ")}`);
    const touchesRule = START.checks.includes(id) || (id === "C1" && START.assumedCoreFields && assumed.length > 0);
    return { check: id, reason: reasons.join("; ") || "capped by the triage", touchesRule };
  });
}

function start(a) {
  const hc = readJson(at(a, "handover-check.json"), "run check first");
  if (sha256(join(hc.runFolder, "handover.json")) !== hc.handoverSha256) refuse("handover.json changed after check: run check again");
  const verdict = hc.verdict?.value;
  const write = (o) => writeJson(at(a, "start.json"), { verdict, ...o });
  if (verdict === "reject") {
    write({ started: false, deviations: [] });
    if (hc.verdict.naiveHint) console.log(NAIVE_LINE);
    refuse("the triage verdict is reject: the DD does not start on a reject, and no OO run is allowed");
  }
  if (verdict === "continue") { write({ started: true, deviations: [] }); return console.log("ok: started (triage continue)"); }
  if (verdict !== "unclear") refuse(`triage verdict ${JSON.stringify(verdict ?? null)} is not continue, unclear or reject: rerun the triage's verdict step`);
  const devs = deviationsOf(hc), ok = a.ok ?? "";
  const missing = devs.filter((d) => !new RegExp(`\\b${d.check}\\b`).test(ok));
  if (!ok || missing.length) {
    write({ started: false, deviations: devs });
    const list = devs.map((d) => `${d.check} (${d.reason}${d.touchesRule ? "; touches the tested rule: grade at most C" : ""})`).join(", ");
    refuse(`the triage verdict is unclear with the deviations ${list}. ${ok ? `The ok does not name ${missing.map((d) => d.check).join(", ")}. ` : ""}Ask the user once whether to run the DD despite each of them, and pass the answer as --ok; it must name every check id (${devs.map((d) => d.check).join(", ")})`);
  }
  write({ started: true, deviations: devs, ok });
  console.log(`ok: started (triage unclear, ok names ${devs.map((d) => d.check).join(", ")})`);
}

function plan(a) {
  const st = started(a);
  if (existsSync(at(a, "dd-results.json"))) refuse(`dd-plan.json is frozen: ${at(a, "dd-results.json")} exists; a changed plan needs a new DD folder`);
  // a run already started may have shown numbers: the plan precedes them
  const ran = existsSync(at(a, "run-list.json")) ? readJson(at(a, "run-list.json")).used ?? [] : [];
  if (ran.length) refuse(`dd-plan.json is frozen: ${ran.join(", ")} already ran; a changed plan needs a new DD folder`);
  const p = readJson(a.from, "write the plan from templates/dd-plan.json");
  const d0 = THRESHOLDS.steps["0"].defaults;
  for (const k of ["plateau", "filters"]) if (p[k] === undefined) refuse(`the plan has no ${k}: see templates/dd-plan.json`);
  p.plateau = { ...p.plateau, tolerance: p.plateau.tolerance ?? [].concat(d0.plateauTolerance)[0] }; // the first value unless the plan names one
  if (!(Number.isFinite(p.plateau.tolerance) && p.plateau.tolerance > 0)) refuse(`the plan's plateau tolerance ${JSON.stringify(p.plateau.tolerance)}: give one plateau tolerance (a number; default ${[].concat(d0.plateauTolerance)[0]}), it labels the stable region`);
  if (!p.plateau.neighbourhood) refuse("the plan's plateau has no neighbourhood (axis -> [low, high] around the author cell)");
  const hc = readJson(at(a, "handover-check.json")), base = hc.roles[hc.costGrid.base ?? "author"];
  const s = readJson(join(hc.runFolder, base.settingsFile));
  // legs with different DTEs (a calendar) -> the plan names the swept leg (index into legs) as plateau.dteLeg
  const dtes = AXES.dte(s);
  if ("dte" in p.plateau.neighbourhood && new Set(dtes).size > 1 && !(Number.isInteger(p.plateau.dteLeg) && dtes[p.plateau.dteLeg] != null))
    refuse(`plan neighbourhood dte: the author_base legs have DTEs ${dtes.join(", ")}; name the swept leg as plateau.dteLeg (its index, 0 to ${dtes.length - 1}); the optimizer sweeps that leg, the others stay fixed`);
  for (const [axis, range] of Object.entries(p.plateau.neighbourhood)) {
    if (!AXES[axis]) refuse(`plan neighbourhood axis "${axis}" is not one of ${Object.keys(AXES).join(", ")}`);
    const [lo, hi] = (Array.isArray(range) && range.length === 2 ? range : []).map((v) => axisNum(axis, v)), cells = (axis === "dte" && p.plateau.dteLeg != null ? [dtes[p.plateau.dteLeg]] : AXES[axis](s)).filter((x) => x != null);
    if (!(lo < hi)) refuse(`plan neighbourhood ${axis} ${fmt(range)}: give [low, high] as ${AXIS_UNIT[axis]}, low < high`);
    if (!cells.some((x) => axisNum(axis, x) >= lo && axisNum(axis, x) <= hi))
      refuse(`plan neighbourhood ${axis} ${fmt(range)} does not contain the author cell (${base.settingsFile}: ${cells.length ? cells.join(", ") : "none"}): centre the range on it${cells.length ? "" : ", or drop the axis (the author has no value for it)"}`);
  }
  // the intake (asked before start) gives vendorTrials; the plan takes it from there
  const intake = readJson(at(a, "intake.json"), "ask the user once and write intake.json (templates/intake.json) before the plan: the plan takes vendorTrials from it");
  const why = intakeError(intake);
  if (why) refuse(why);
  const vendorTrialsAssumed = intake.vendorTrials === null, vendorTrials = vendorTrialsAssumed ? d0.vendorTrials : intake.vendorTrials;
  const notes = [];
  p.reused = reusedOf(a, p.reused ?? [], p.plateau, notes);
  writeJson(at(a, "dd-plan.json"), { ...p, vendorTrials, vendorTrialsAssumed, deviations: st.deviations, handoverSha256: hc.handoverSha256 });
  const bare = p.reused.filter((r) => !r.record).map((r) => r.name);
  console.log(`ok: dd-plan.json written (vendor trials ${vendorTrials}${vendorTrialsAssumed ? ", assumed" : ""}, from intake.json${bare.length ? `; reused ${bare.join(", ")}: no optimum-check record in the source DD, its plateau will be listed not run` : ""}${notes.map((x) => `; ${x}`).join("")}); frozen once a run may run or dd-results.json exists`);
}

const fmt = (r) => Array.isArray(r) ? `[${r.map((v) => typeof v === "string" ? v : JSON.stringify(v)).join(", ")}]` : JSON.stringify(r ?? null);

/** an earlier DD's optimization is reused only as a used optimization of that DD's run
 *  list; its id and optimum-check record come from that DD's dd-results.json (by run name), never typed. Without a
 *  record in the current form it is kept with record false: the grade lists its axis's plateau not run. */
function reusedOf(a, list, { tolerance: tol, neighbourhood: nb }, notes) {
  if (!Array.isArray(list)) refuse("the plan's reused must be a list of {name, kind, sourceDd} (and axis when the source names the run by its Option Omega id)");
  const names = new Set();
  return list.map((r) => {
    const src = r.sourceDd && resolve(r.sourceDd);
    if (!r.name || r.kind !== "optimization" || !src)
      refuse(`reused ${JSON.stringify(r.name ?? null)} needs name, kind "optimization" and sourceDd (the earlier DD folder), as that DD's run list has them; the optimum check's scratch runs belong to its record and are not listed`);
    if (names.has(r.name)) refuse(`reused "${r.name}" twice: every run once`);
    names.add(r.name);
    if (src === resolve(a["dd-folder"])) refuse(`reused "${r.name}": sourceDd is this DD; list a run of this DD in runs`);
    const rl = readJson(join(src, "run-list.json"), `reused "${r.name}": ${src} is not a DD folder with a run list; name the DD folder that ran it`);
    // a run used under an earlier list of that DD sits in its `earlier`
    const used = [...(rl.earlier ?? []), ...(rl.runs ?? [])].filter((x) => x.kind === r.kind && rl.used?.includes(x.name)).map((x) => x.name);
    if (!used.includes(r.name))
      refuse(`reused "${r.name}" is no used ${r.kind} of ${src}/run-list.json (used ${r.kind}s there: ${used.join(", ") || "none"}): name one of them, or list a new ${r.kind} in runs`);
    const resFile = join(src, "dd-results.json"), res = readJson(resFile, `reused "${r.name}": ${src} saved no results; list a new optimization in runs`), rec = sourceRecord(res, r.name);
    // its cells enter the hurdle N and the trial variance, and its grid spans the plan neighbourhood
    const c = sourceCells(res, r.name, r.axis), n = (v) => axisNum(c.axis, v), range = nb?.[c.axis];
    if (c.error) refuse(`reused "${r.name}": ${resFile}: ${c.error}, or list a new optimization in runs`);
    if (r.axis != null && r.axis !== c.axis) refuse(`reused "${r.name}" is the source's verdict on ${c.axis}, not ${r.axis}: give its axis`);
    if (!range) refuse(`reused "${r.name}" sweeps ${c.axis}, which is not in the plan neighbourhood (${Object.keys(nb ?? {}).join(", ")}): add ${c.axis} [${c.grid[0]}, ${c.grid.at(-1)}], or drop the reused run`);
    if (n(c.grid[0]) !== n(range[0]) || n(c.grid.at(-1)) !== n(range[1]))
      refuse(`reused "${r.name}": its grid in ${resFile} runs ${c.grid[0]} to ${c.grid.at(-1)}, the plan neighbourhood ${c.axis} is ${fmt(range)}: set the neighbourhood to [${c.grid[0]}, ${c.grid.at(-1)}] (it must hold the author cell), or list a new optimization in runs`);
    if (rec && rec.optimumCheck.inputs.tolerance !== tol)
      refuse(`reused "${r.name}": its optimum check in ${resFile} ran at tolerance ${rec.optimumCheck.inputs.tolerance}, the plan's is ${tol}: set plateau.tolerance to ${rec.optimumCheck.inputs.tolerance}, or list a new optimization in runs`);
    if (c.missing.length) notes.push(`${r.name}: cell${c.missing.length > 1 ? "s" : ""} ${c.missing.join(", ")} without a Sharpe (counted in N, left out of the trial variance)`);
    return { name: r.name, kind: r.kind, sourceDd: src, axis: c.axis, id: rec?.optimumCheck.inputs.optimizationId ?? null, record: !!rec };
  });
}

const costsOf = (s) => canonical(Object.fromEntries(COST_FIELDS.map((k) => [k, s[k] ?? null])));
const stopModes = (s) => canonical((s.exitConditions ?? []).filter((x) => x.maxLoss).map((x) => !!x.useIntraMinuteStop));

function runs(a) {
  started(a);
  const plan = readJson(at(a, "dd-plan.json"), "run plan first: the plan is written before any DD run"), axes = Object.keys(plan.plateau?.neighbourhood ?? {});
  if (existsSync(at(a, "dd-results.json"))) refuse(`the run list is part of the frozen plan: ${at(a, "dd-results.json")} exists; more runs need a new DD folder`);
  // R6/R8: runs an earlier list used stay in the count and in `used`; its unused runs lapse.
  const old = existsSync(at(a, "run-list.json")) ? readJson(at(a, "run-list.json")) : null;
  const earlier = old ? [...(old.earlier ?? []), ...old.runs.filter((r) => old.used.includes(r.name))] : [];
  const hc = readJson(at(a, "handover-check.json"), "run check first");
  const list = readJson(a.from, "write the run list from templates/run-list.json");
  if (!Array.isArray(list) || !list.length) refuse("the run list is empty or not an array");
  const settings = Object.fromEntries(Object.entries(hc.roles).map(([r, x]) => [r, readJson(join(hc.runFolder, x.settingsFile))]));
  const roleHash = Object.fromEntries(Object.entries(settings).map(([r, s]) => [r, hashOf(s)]));
  const roleCosts = Object.fromEntries(Object.entries(settings).map(([r, s]) => [r, costsOf(s)]));
  const count = {}, seen = new Set(earlier.map((r) => r.name)), out = [];
  for (const r of earlier) count[r.kind] = (count[r.kind] ?? 0) + 1;
  // one sweep per axis, so the grade's N counts each cell once; a run named as a reused one is that sweep
  const swept = new Map([...(plan.reused ?? []).filter((r) => r.kind === "optimization").map((r) => [r.axis, { name: r.name, of: `the plan's reused "${r.name}"` }]),
    ...earlier.filter((r) => r.ranges).map((r) => [Object.keys(r.ranges)[0], { name: r.name, of: `"${r.name}" of an earlier run list` }])]);
  for (const r of list) {
    if (!r.name || seen.has(r.name)) refuse(`run ${JSON.stringify(r.name ?? null)}: every run needs its own name`);
    seen.add(r.name);
    if (!LIMITS[r.kind]) refuse(`run "${r.name}": kind ${JSON.stringify(r.kind ?? null)} is not ${Object.keys(LIMITS).join(", ")}`);
    if (r.role && (TRIAGE_ROLES.includes(r.role) || hc.roles[r.role]))
      refuse(`run "${r.name}" is the triage role ${r.role}: the DD never reruns a triage run; ${hc.roles[r.role] ? "read it from the handover" : "its items stay not run"}`);
    if ((count[r.kind] = (count[r.kind] ?? 0) + 1) > LIMITS[r.kind])
      refuse(`more than ${LIMITS[r.kind]} ${r.kind} runs${earlier.length ? `, counting the ${earlier.length} an earlier list used` : ""}: over the DD budget (thresholds.json budget); drop one`);
    // an optimization names the plan axes it sweeps (`axes`, or the keys of
    // `ranges`); its ranges are the frozen plan's neighbourhood of them, copied here; without one it is a rerun
    const sx = r.kind !== "optimization" ? [] : r.axes ?? Object.keys(r.ranges ?? {});
    if (r.kind === "optimization" && (!Array.isArray(sx) || !sx.length || !sx.every((k) => axes.includes(k))))
      refuse(`optimization "${r.name}": axes ${JSON.stringify(sx)} must name plan axes (${axes.join(", ")}): an optimization without one is a rerun of its settings; runs copies each axis's range from the plan`);
    // one axis per optimization; the grade counts one grid per axis
    if (sx.length > 1)
      refuse(`optimization "${r.name}" sweeps ${sx.length} axes (${sx.join(", ")}): one axis per optimization; list one optimization per axis (e.g. ${sx.map((k) => `"${r.name} ${k}" with axes ["${k}"]`).join(", ")})`);
    const was = sx.length ? swept.get(sx[0]) : null;
    if (was && was.name !== r.name) refuse(`optimization "${r.name}" sweeps ${sx[0]}, which ${was.of} sweeps already: one sweep per axis (its cells count once in N); drop "${r.name}"`);
    if (sx.length) swept.set(sx[0], { name: r.name, of: `"${r.name}" of this run list` });
    const ranges = sx.length ? Object.fromEntries(sx.map((k) => [k, plan.plateau.neighbourhood[k]])) : null, sweeps = !!ranges;
    let settingsSha256 = null;
    if (r.settingsFile) {
      const s = readJson(r.settingsFile);
      settingsSha256 = hashOf(s);
      // an optimization starts from the author_base settings (OO sweeps its fields as ranges); a backtest or scratch run equal to a role is a rerun
      const same = Object.keys(roleHash).find((role) => roleHash[role] === settingsSha256 && !(sweeps && role === hc.costGrid.base));
      if (same) refuse(`run "${r.name}" (${r.kind}) has the settings of the triage's ${same} run: ${r.kind !== "optimization" ? "read that run from the handover instead of a rerun" : `an optimization starts from the ${hc.costGrid.base} settings`}`);
      if (!Object.values(roleCosts).includes(costsOf(s)))
        refuse(`run "${r.name}": its cost fields (${COST_FIELDS.join(", ")}) equal no triage run's; start from the author_base or cost_2x settings, never type a cost value`);
      if (settings.author_base && stopModes(s) !== stopModes(settings.author_base) && stopModes(s) !== "[]")
        refuse(`run "${r.name}": its stops' intra-minute setting differs from the author_base run's; keep the triage's stop mode`);
    } else refuse(`${r.kind} "${r.name}" has no settingsFile: ${r.kind === "optimization" ? `name the ${hc.costGrid.base} settings as the triage saved them` : "save the cell's settings (the author_base settings with only the tested fields changed) and list it"}`);
    out.push({ name: r.name, kind: r.kind, settingsFile: r.settingsFile ?? null, settingsSha256, ranges, why: r.why ?? null });
  }
  writeJson(at(a, "run-list.json"), { approved: false, runs: out, earlier, used: earlier.map((r) => r.name) });
  console.log(`ok: run list of ${out.length} (${earlier.length ? `${earlier.length} used before; ` : ""}${Object.entries(count).map(([k, n]) => `${n} ${k}`).join(", ")} in all), not approved: read Option Omega get_usage_limits into oo-usage.json, ask the user once naming every run and the day's limits, then approve`);
}

function approve(a) {
  started(a);
  const rl = readJson(at(a, "run-list.json"), "run runs first");
  if (!a.ok?.trim()) refuse("--ok needs the user's words");
  // the runs against the user's Option Omega daily limit, as get_usage_limits answered before the ok.
  // Without oo-usage.json the grade lists the daily limit as not read; Option Omega itself refuses a run over it.
  const u = existsSync(at(a, "oo-usage.json")) ? readJson(at(a, "oo-usage.json")) : null;
  const need = {};
  for (const r of rl.runs) need[OO_LIMIT[r.kind]] = (need[OO_LIMIT[r.kind]] ?? 0) + 1;
  if (u) for (const k of ["backtests", "optimizations"]) {
    if (!["used", "dailyLimit", "remaining"].every((f) => Number.isInteger(u[k]?.[f]))) refuse(`oo-usage.json ${k} needs used, dailyLimit, remaining (get_usage_limits as answered)`);
    if ((need[k] ?? 0) > u[k].remaining) refuse(`the list needs ${need[k]} ${k}, Option Omega has ${u[k].remaining} left today (${u[k].used} of ${u[k].dailyLimit} used): drop runs or wait for the reset (${u.resetsAt ?? "midnight US Eastern"})`);
  }
  const usage = u && { backtests: u.backtests, optimizations: u.optimizations, resetsAt: u.resetsAt ?? null };
  writeJson(at(a, "run-list.json"), { ...rl, approved: true, ok: a.ok, usage, runsSha256: hashOf(rl.runs) });
  console.log(`ok: approved ${rl.runs.map((r) => r.name).join(", ")}`);
}

function mayRun(a) {
  started(a);
  readJson(at(a, "dd-plan.json"), "run plan first");
  const rl = readJson(at(a, "run-list.json"), "run runs, then ask the user once and approve");
  if (!rl.approved || rl.runsSha256 !== hashOf(rl.runs)) refuse("no user ok for the current run list: ask once naming every run, then approve");
  const r = rl.runs.find((x) => x.name === a.name);
  if (!r) refuse(`"${a.name}" is not in the approved run list: more runs need a new run list and a new ok`);
  if (r.settingsFile && hashOf(readJson(r.settingsFile)) !== r.settingsSha256) refuse(`the settings of "${a.name}" changed after the ok: run runs and ask again`);
  if (!rl.used.includes(a.name)) writeJson(at(a, "run-list.json"), { ...rl, used: [...rl.used, a.name] });
  console.log(`ok: ${a.name} (${r.kind}) may run`);
}

/** dd-results.json is opened here, after the plan and the ok, so its plan sha256 precedes every DD number. */
function results(a) {
  started(a);
  const f = at(a, "dd-results.json"), planFile = at(a, "dd-plan.json");
  if (existsSync(f)) refuse(`${f} already exists: add the tools' answers to it`);
  readJson(planFile, "run plan first: the plan is written before any DD number");
  const rl = existsSync(at(a, "run-list.json")) ? readJson(at(a, "run-list.json")) : null;
  if (rl && !(rl.approved && rl.runsSha256 === hashOf(rl.runs))) refuse("the run list is not approved: ask the user once naming every run, approve, then open the results");
  const t = readJson(join(SKILL, "templates", "dd-results.json"));
  writeJson(f, { ...t, ddPlanSha256: sha256(planFile), openedAt: new Date().toISOString() });
  console.log(`ok: ${f} opened for dd-plan.json ${sha256(planFile).slice(0, 12)}; the plan and the run list are frozen now`);
}

const COMMANDS = {
  check: [check, ["run-folder", "dd-folder"]], start: [start, ["dd-folder"]], plan: [plan, ["dd-folder", "from"]],
  runs: [runs, ["dd-folder", "from"]], approve: [approve, ["dd-folder", "ok"]], "may-run": [mayRun, ["dd-folder", "name"]],
  results: [results, ["dd-folder"]],
};
const [cmd, ...rest] = process.argv.slice(2);
if (!COMMANDS[cmd]) refuse(`usage: dd-run-request.mjs ${Object.keys(COMMANDS).join("|")} ... (see the header)`);
COMMANDS[cmd][0](args(NAME, rest, COMMANDS[cmd][1]));
