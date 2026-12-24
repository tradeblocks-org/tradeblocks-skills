// Unknown schema version, missing block, no handover.json, a label not in the block, a handover whose sha256 is in no
// verdict-log line -> refused. A handover without cost_2x or naive -> dependent items not run and listed; no rerun.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { rmSync, writeFileSync, existsSync } from "node:fs";
import { cli, caseFolders, startedCase, readJson, writeJson } from "./dd-helpers.mjs";

const check = (c) => cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
const refused = (c, pattern) => {
  const r = check(c);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, pattern);
  assert.ok(!existsSync(join(c.dd, "handover-check.json")), "no handover-check.json on a refusal");
};

test("the synthetic handover passes the check", () => {
  const c = caseFolders();
  const r = check(c);
  assert.equal(r.code, 0, r.text);
  const hc = readJson(join(c.dd, "handover-check.json"));
  assert.deepEqual(hc.costGrid, { 0: "author", base: "author_base", "2x": "cost_2x" });
  assert.deepEqual(hc.notRun, []);
});

test("unknown schema version: refused, naming it", () => {
  refused(caseFolders((h) => { h.schemaVersion = "lambo-handover/2"; }), /lambo-handover\/2/);
});

test("block not found in TradeBlocks: refused", () => {
  const c = caseFolders();
  writeJson(join(c.dd, "tb-block.json"), { error: "block not found" });
  refused(c, /dd-synthetic-block/);
});

test("TradeBlocks answered for another block: refused", () => {
  const c = caseFolders();
  writeJson(join(c.dd, "tb-block.json"), { ...readJson(join(c.dd, "tb-block.json")), blockId: "other" });
  refused(c, /dd-synthetic-block/);
});

test("a role's label is not a strategy in the block: refused, naming the label", () => {
  const c = caseFolders();
  const b = readJson(join(c.dd, "tb-block.json"));
  b.strategies = b.strategies.filter((s) => s.name !== "SYN author naive");
  writeJson(join(c.dd, "tb-block.json"), b);
  refused(c, /SYN author naive/);
});

test("no handover.json: refused", () => {
  const c = caseFolders();
  rmSync(join(c.run, "handover.json"));
  refused(c, /handover\.json/);
});

test("handover.json in no verdict-log line (changed after the triage): refused", () => {
  const c = caseFolders();
  writeFileSync(c.log, JSON.stringify({ case: "synthetic", handoverSha256: "0".repeat(64) }) + "\n");
  refused(c, /verdict log|sha256/i);
});

test("no cost_2x: the 2x cost item is not run and listed, the grid keeps 0 and base", () => {
  const c = caseFolders((h) => { delete h.runs.cost_2x; });
  const r = check(c);
  assert.equal(r.code, 0, r.text);
  const hc = readJson(join(c.dd, "handover-check.json"));
  assert.deepEqual(hc.costGrid, { 0: "author", base: "author_base", "2x": null });
  assert.ok(hc.notRun.some((x) => x.step === 3 && /cost_2x/.test(x.reason)), JSON.stringify(hc.notRun));
});

test("no naive: every excess-over-naive item is not run and listed", () => {
  const c = caseFolders((h) => { delete h.runs.naive; });
  const r = check(c);
  assert.equal(r.code, 0, r.text);
  const hc = readJson(join(c.dd, "handover-check.json"));
  const step1 = hc.notRun.filter((x) => x.step === 1).map((x) => x.item);
  for (const item of ["psrExcess", "dsrExcessAtHurdle", "breakEvenTrials"]) assert.ok(step1.includes(item), `${item} not listed: ${step1}`);
  assert.ok(hc.notRun.every((x) => /naive/.test(x.reason)));
});

for (const role of ["cost_2x", "naive"]) {
  test(`no ${role}: the DD never reruns it (run request refuses the role)`, () => {
    const c = startedCase((h) => { delete h.runs[role]; });
    // Settings equal to no remaining role, so only the rerun rule can refuse it.
    const s = readJson(join(c.run, "author.settings.json"));
    s.entryTime = "11:00";
    writeJson(join(c.root, "rerun.json"), s);
    writeJson(join(c.root, "runs.json"), [{ name: `${role} again`, role, kind: "backtest", settingsFile: join(c.root, "rerun.json") }]);
    const r = cli("dd-run-request.mjs", "runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json"));
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, new RegExp(role));
    assert.match(r.text, /rerun/);
  });
}
