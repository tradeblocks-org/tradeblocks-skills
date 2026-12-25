// dd-plan.json edited after the DD results -> the DD log line is refused (hash mismatch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { cli, startedCase, graded, readJson, writeJson, sha256, STRONG, PLAN } from "./dd-helpers.mjs";

const log = (c) => cli("dd-grade.mjs", "log", "--dd-folder", c.dd, "--verdict-log", c.log);
const lines = (f) => readFileSync(f, "utf8").trim().split("\n");

test("unchanged plan: one DD line with stage dd, both hashes, grade and outcome", () => {
  const c = startedCase();
  assert.equal(graded(c, { res: STRONG() }).g.code, 0);
  const r = log(c);
  assert.equal(r.code, 0, r.text);
  const all = lines(c.log);
  assert.equal(all.length, 2, "triage line kept, one DD line appended");
  const dd = JSON.parse(all[1]);
  assert.equal(dd.stage, "dd");
  assert.equal(dd.handoverSha256, sha256(join(c.run, "handover.json")));
  assert.equal(dd.ddPlanSha256, sha256(join(c.dd, "dd-plan.json")));
  assert.ok(dd.grade && dd.outcome && dd.results && Array.isArray(dd.ooRuns));
  assert.deepEqual(JSON.parse(all[0]), { case: "synthetic", handoverSha256: dd.handoverSha256 }, "triage line unchanged");
});

test("plan edited after the results: log line refused, verdict log unchanged", () => {
  const c = startedCase();
  assert.equal(graded(c, { res: STRONG() }).g.code, 0);
  const p = readJson(join(c.dd, "dd-plan.json"));
  p.minImprovement.value = 0.01;
  writeJson(join(c.dd, "dd-plan.json"), p);
  const before = readFileSync(c.log, "utf8");
  const r = log(c);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /dd-plan\.json/);
  assert.match(r.text, /sha256|hash/i);
  assert.equal(readFileSync(c.log, "utf8"), before);
});

test("the plan command refuses to rewrite the plan once results exist", () => {
  const c = startedCase();
  graded(c, { res: STRONG() });
  const frozen = readFileSync(join(c.dd, "dd-plan.json"), "utf8");
  writeJson(join(c.root, "plan2.json"), { ...PLAN, vendorTrials: 1 });
  const r = cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", join(c.root, "plan2.json"));
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /frozen|dd-results/);
  assert.equal(readFileSync(join(c.dd, "dd-plan.json"), "utf8"), frozen);
});

test("the plan command refuses to rewrite the plan once a listed run may run: its numbers could have been seen", () => {
  const c = startedCase(), from = join(c.root, "p.json"), rl = join(c.dd, "run-list.json");
  writeJson(from, { ...PLAN, reused: [] });
  const plan = () => cli("dd-run-request.mjs", "plan", "--dd-folder", c.dd, "--from", from);
  writeJson(rl, { approved: true, runs: [{ name: "dte sweep", kind: "optimization" }], earlier: [], used: [] });
  assert.equal(plan().code, 0, "approved but nothing ran: the plan may change");
  writeJson(rl, { ...readJson(rl), used: ["dte sweep"] });
  const before = readFileSync(join(c.dd, "dd-plan.json"), "utf8"), r = plan();
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /dd-plan\.json is frozen: dte sweep already ran; a changed plan needs a new DD folder/);
  assert.equal(readFileSync(join(c.dd, "dd-plan.json"), "utf8"), before);
});
