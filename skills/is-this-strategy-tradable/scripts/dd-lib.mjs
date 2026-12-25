// Shared helpers of the DD scripts: arguments, JSON files, hashes, refusals.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..");
export const THRESHOLDS = JSON.parse(readFileSync(join(SKILL, "thresholds.json"), "utf8"));

/** Prints "<script>: REFUSED: <why>" (the why names the next step) and exits 1. */
export function refuse(script, why) {
  process.stderr.write(`${script}: REFUSED: ${why}\n`);
  process.exit(1);
}

/** --key value pairs after the subcommand (a key followed by another key or nothing is a flag: "true"); a missing
 *  required key refuses. */
export function args(script, argv, required) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) refuse(script, `unexpected argument ${JSON.stringify(argv[i])}`);
    const flag = i + 1 >= argv.length || argv[i + 1].startsWith("--");
    a[argv[i].slice(2)] = flag ? "true" : argv[i + 1];
    if (!flag) i++;
  }
  for (const k of required) if (!a[k]) refuse(script, `--${k} is required`);
  return a;
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
export const writeJson = (file, o) => writeFileSync(file, JSON.stringify(o, null, 2) + "\n");

/** Reads a JSON file; a missing or unreadable file refuses with `hint` as the next step. */
export function readJson(script, file, hint) {
  if (!existsSync(file)) refuse(script, `${file} not found${hint ? `: ${hint}` : ""}`);
  try { return JSON.parse(readFileSync(file, "utf8")); }
  catch (e) { refuse(script, `${file} is not valid JSON (${e.message})${hint ? `: ${hint}` : ""}`); }
}

/** JSON with sorted keys at every level: equal content gives equal text, whatever the key order. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
export const hashOf = (v) => createHash("sha256").update(canonical(v)).digest("hex");

/** one unit per plan axis, in the plan, the run list and step 2 alike; entryTime is Option Omega's
 *  "HH:MM" (seconds allowed), compared as minutes. NaN for a value in another unit. */
export const AXIS_UNIT = { dte: "days (a number)", profitTarget: "percent (a number)", stop: "percent (a number)", entryTime: '"HH:MM" (Option Omega\'s entryTime)' };
export function axisNum(axis, v) {
  if (axis !== "entryTime") return typeof v === "number" && Number.isFinite(v) ? v : NaN;
  const m = typeof v === "string" && /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  return m ? 60 * m[1] + +m[2] + (m[3] ?? 0) / 60 : NaN;
}

/** the intake answers vendorTrials (a positive integer, or null when unknown); the plan
 *  takes it from there (null -> the default, marked assumed). The refusal, or null. */
export function intakeError(intake) {
  if (!("vendorTrials" in intake) || !(intake.vendorTrials === null || (Number.isInteger(intake.vendorTrials) && intake.vendorTrials > 0)))
    return `intake.json vendorTrials ${JSON.stringify(intake.vendorTrials)}: ask the user how many variants the vendor tried (a positive integer, or null when unknown; the rule sheet's variants_tried is not that answer)`;
  return null;
}

/** a reused optimization's verdict in its source DD's dd-results.json, found by its run
 *  name, in the current form (is-this-optimum-real's record); the fields the grade takes from it, or null without one. */
export function sourceRecord(res, name) {
  const p = (res?.step2?.plateau ?? []).find((x) => x.optimization === name), oc = p?.optimumCheck, i = oc?.inputs;
  if (!(oc?.skill === "is-this-optimum-real" && typeof oc.version === "string" && oc.version && typeof i?.optimizationId === "string"
    && typeof i.metric === "string" && Number.isFinite(i.tolerance) && typeof oc.pattern === "string")) return null;
  return Object.fromEntries(["optimumCheck", "grid", "sharpe", "vendorCell"].filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
}

/** A reused optimization's swept cells in its source DD's dd-results.json, with or
 *  without a record: the step-2 verdict naming it by run name, else (a form without a record names the Option Omega id) the
 *  one verdict on `axis`. {axis, grid, sharpe, vendorCell, missing}, or {error} naming what is missing.
 *  A cell without a Sharpe (no trades) stays a cell; `missing` lists it. */
export function sourceCells(res, name, axis) {
  const all = res?.step2?.plateau ?? [], byName = all.filter((x) => x.optimization === name), byAxis = all.filter((x) => x.axis === axis);
  const p = byName.length === 1 ? byName[0] : !byName.length && axis && byAxis.length === 1 ? byAxis[0] : null;
  if (!p) return { error: byName.length > 1 ? `the source names ${name} in ${byName.length} verdicts` : axis ? `the source has ${byAxis.length} verdicts on ${axis} and none names ${name}`
    : `the source's step2.plateau names no optimization ${JSON.stringify(name)} (an older form names its Option Omega id): add its axis to the reused entry` };
  const sharpe = p.sharpe && typeof p.sharpe === "object" ? p.sharpe : null;
  const grid = Array.isArray(p.grid) ? p.grid : sharpe ? Object.keys(sharpe).map((k) => p.axis === "entryTime" ? k : Number(k)).sort((x, y) => axisNum(p.axis, x) - axisNum(p.axis, y)) : [];
  if (!sharpe || !grid.length || !grid.includes(p.vendorCell))
    return { error: `the source's verdict on ${p.axis} has no per-cell Sharpe {cell: Sharpe} or no vendor cell in its grid` };
  return { axis: p.axis, grid, sharpe, vendorCell: p.vendorCell, missing: noSharpe({ grid, sharpe }) };
}

/** the cells of a sweep without a finite Sharpe (Option Omega gives none for a cell with no trades). */
export const noSharpe = (p) => p.grid.filter((x) => !Number.isFinite(p.sharpe?.[String(x)]));
