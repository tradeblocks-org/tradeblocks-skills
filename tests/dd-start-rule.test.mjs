// Start rule: reject -> refused, naive hint repeated; unclear without ok -> no Option Omega call; continue -> no Option
// Omega call before the run-list ok.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { cli, caseFolders, startedCase, unclear, writeJson, readJson } from "./dd-helpers.mjs";

const NAIVE_LINE = /trade it instead of this strategy/;
const mayRun = (c, name = "dte sweep") => cli("dd-run-request.mjs", "may-run", "--dd-folder", c.dd, "--name", name);
const runList = (c) => {
  // an optimization names the author_base settings and the swept plan axis
  writeJson(join(c.root, "runs.json"), [{ name: "dte sweep", kind: "optimization", settingsFile: join(c.run, "author_base.settings.json"), ranges: { dte: [21, 45] } }]);
  return cli("dd-run-request.mjs", "runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json"));
};

for (const naiveHint of [true, false]) {
  test(`reject (naiveHint ${naiveHint}): refused, naive line ${naiveHint ? "repeated" : "absent"}, no OO call`, () => {
    const c = caseFolders((h) => { h.verdict = { ...h.verdict, value: "reject", failing: ["C4"], gateFailed: true, naiveHint }; });
    assert.equal(cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log).code, 0);
    const st = cli("dd-run-request.mjs", "start", "--dd-folder", c.dd, "--ok", "yes");
    assert.equal(st.code, 1, st.text);
    assert.match(st.text, /reject/);
    if (naiveHint) assert.match(st.out, NAIVE_LINE); else assert.doesNotMatch(st.text, NAIVE_LINE);
    assert.notEqual(mayRun(c).code, 0, "an OO run allowed after a reject");
  });
}

test("unclear without ok: refused, the question names every deviation, no OO call", () => {
  const c = startedCase(unclear([{ id: "C3", reason: "maxYearDteMismatchShare" }, { id: "C4", reason: "ciLow" }]));
  assert.equal(c.chk.code, 0, c.chk.text);
  assert.equal(c.st.code, 1, c.st.text);
  assert.match(c.st.text, /C3/);
  assert.match(c.st.text, /C4/);
  assert.notEqual(c.pl.code, 0, "plan written without a start");
  assert.notEqual(runList(c).code, 0, "run list written without a start");
  assert.notEqual(mayRun(c).code, 0);
});

test("unclear with an ok that does not name every deviation: refused, naming the missing one", () => {
  const c = startedCase(unclear([{ id: "C3", reason: "maxYearDteMismatchShare" }, { id: "C4", reason: "ciLow" }]), "yes, go ahead despite C4");
  assert.equal(c.st.code, 1, c.st.text);
  assert.match(c.st.text, /C3/);
  assert.ok(!existsSync(join(c.dd, "start.json")) || readJson(join(c.dd, "start.json")).started === false, "not started");
  assert.notEqual(cli("dd-run-request.mjs", "may-run", "--dd-folder", c.dd, "--name", "dte sweep").code, 0);
});

test("continue: started, but no OO call before the run-list ok", () => {
  const c = startedCase();
  assert.equal(c.st.code, 0, c.st.text);
  assert.equal(readJson(join(c.dd, "start.json")).started, true);
  assert.equal(c.pl.code, 0, c.pl.text);
  assert.notEqual(mayRun(c).code, 0, "no run list yet");
  assert.equal(runList(c).code, 0);
  assert.equal(readJson(join(c.dd, "run-list.json")).approved, false);
  const before = mayRun(c);
  assert.notEqual(before.code, 0, "OO run allowed before the ok");
  assert.match(before.text, /ok/);
  assert.equal(cli("dd-run-request.mjs", "approve", "--dd-folder", c.dd, "--ok", "yes, run the dte sweep").code, 0);
  assert.equal(mayRun(c).code, 0);
  assert.notEqual(mayRun(c, "not in the list").code, 0, "a run outside the approved list");
});
