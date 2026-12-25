// A DD run whose settings equal a triage role's settings file is refused (here: naive).
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { cli, startedCase, readJson, writeJson } from "./dd-helpers.mjs";

const request = (c, runs) => {
  writeJson(join(c.root, "runs.json"), runs);
  return cli("dd-run-request.mjs", "runs", "--dd-folder", c.dd, "--from", join(c.root, "runs.json"));
};
/** Same settings, keys in reverse order (equality is on content, not bytes). */
const reordered = (o) => Object.fromEntries(Object.entries(o).reverse());

test("a backtest with the naive settings is refused, naming the role", () => {
  const c = startedCase();
  writeJson(join(c.root, "same.json"), readJson(join(c.run, "naive.settings.json")));
  const r = request(c, [{ name: "no target", kind: "backtest", settingsFile: join(c.root, "same.json") }]);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /naive/);
  assert.ok(!existsSync(join(c.dd, "run-list.json")), "no run list on a refusal");
});

test("equal content in another key order is refused too", () => {
  const c = startedCase();
  writeJson(join(c.root, "same.json"), reordered(readJson(join(c.run, "naive.settings.json"))));
  const r = request(c, [{ name: "no target", kind: "backtest", settingsFile: join(c.root, "same.json") }]);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /naive/);
});

test("every role is compared, not only naive (author = the cost-0 run)", () => {
  const c = startedCase();
  writeJson(join(c.root, "same.json"), readJson(join(c.run, "author.settings.json")));
  const r = request(c, [{ name: "cost0", kind: "backtest", settingsFile: join(c.root, "same.json") }]);
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /author/);
});

test("a new rule variant is accepted and listed unapproved", () => {
  const c = startedCase();
  const s = readJson(join(c.run, "author.settings.json"));
  s.legs[0].daysToExpiration = 29;
  writeJson(join(c.root, "variant.json"), s);
  const r = request(c, [{ name: "dte 29", kind: "backtest", settingsFile: join(c.root, "variant.json") }]);
  assert.equal(r.code, 0, r.text);
  const list = readJson(join(c.dd, "run-list.json"));
  assert.equal(list.approved, false);
  assert.deepEqual(list.runs.map((x) => x.name), ["dte 29"]);
});
