// Four inputs are required and fail closed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, sha256, STRONG, PLAN } from "./dd-helpers.mjs";

const rr = (...a) => cli("dd-run-request.mjs", ...a);

test("plan without intake.json is refused, naming the intake as the next step", () => {
  const c = startedCase();
  rmSync(join(c.dd, "intake.json"), { force: true });
  writeJson(join(c.root, "p.json"), PLAN);
  const r = rr("plan", "--dd-folder", c.dd, "--from", join(c.root, "p.json"));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /intake.json not found: ask the user once and write intake.json/);
});

test("a plateau verdict without its optimization and optimum-check record is refused", () => {
  const r = STRONG(); delete r.step2.plateau[0].optimization; delete r.step2.plateau[0].optimumCheck;
  const { g } = graded(startedCase(), { res: r });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /optimization null is no used optimization of run-list.json and no reused one/);
});

test("a stable pattern without the per-cell Sharpe is refused (the grade sets the region and counts the cells)", () => {
  const r = STRONG(); r.step2.plateau[0].sharpe = null; r.step2.plateau[0].region = [21, 59];
  const { g } = graded(startedCase(), { res: r });
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /has no per-cell Sharpe \{cell: Sharpe\}/);
});

test("dd-results.json not opened by results (no openedAt) is refused", () => {
  const c = startedCase();
  writeJson(join(c.dd, "intake.json"), { trackRecord: "backtest-only", vendorTrials: 100 });
  writeJson(join(c.dd, "dd-results.json"), { ddPlanSha256: sha256(join(c.dd, "dd-plan.json")), ...STRONG() });
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  assert.equal(g.code, 1, g.text);
  assert.match(g.text, /dd-results.json was not opened by dd-run-request.mjs results/);
});
