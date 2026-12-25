// get_block_info as TradeBlocks answers it, and sampled trades without quotes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { cli, caseFolders, readJson, writeJson, openResults } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";

test("get_block_info as TradeBlocks answers it (strategies as plain names) passes the check", () => {
  const c = caseFolders();
  const block = readJson(join(c.dd, "tb-block.json"));
  writeJson(join(c.dd, "tb-block.json"), { ...block, strategies: block.strategies.map((s) => s.name) });
  const r = cli("dd-run-request.mjs", "check", "--run-folder", c.run, "--dd-folder", c.dd, "--verdict-log", c.log);
  assert.equal(r.code, 0, r.text);
});

// A quote store may hold same-day expiries only, so no leg of a 60/90-DTE calendar has a quote. A trade inside the
// quote dates is not audited unless every leg had a quote at entry and exit.
import { existsSync } from "node:fs";
import { sha256, startedCase, STRONG } from "./dd-helpers.mjs";
const gradeAudit = (sample) => {
  const c = startedCase();
  const res = STRONG();
  res.step3 = { fillAudit: toolAudit(sample, { quoteRange: { from: "2019-03-01", through: "2024-12-31" }, tradesInRecord: 400, tradesInQuoteRange: 400 }) };
  writeJson(join(c.dd, "intake.json"), { trackRecord: "audited", vendorTrials: 100 });
  openResults(c, res);
  const g = cli("dd-grade.mjs", "grade", "--dd-folder", c.dd);
  return { g, grade: g.code === 0 && existsSync(join(c.dd, "grade.json")) ? readJson(join(c.dd, "grade.json")) : null };
};
const trade = (legsQuoted, drawnAs = "random") => toolTrade(drawnAs, { legsQuoted });
const days = (legsQuoted) => [trade(legsQuoted, "worstDay"), trade(legsQuoted, "bestDay")]; // the sample holds both kinds of days

test("a sampled trade without quotes for its legs is not audited; none quoted -> the fill audit is not run", () => {
  const none = gradeAudit(days(false)).grade;
  assert.match(none.notRun.find((n) => n.item === "fillAudit").reason, /no sampled trade has a quote for every leg/);
  const some = gradeAudit([trade(false), ...days(true)]).grade;
  assert.match(some.notRun.find((n) => n.item === "fillAuditNoLegQuotes").reason, /1 of 3 sampled trades/);
  assert.ok(!some.notRun.some((n) => n.item === "fillAudit"));
  const all = gradeAudit(days(true)).grade;
  assert.ok(!all.notRun.some((n) => /^fillAudit/.test(n.item)));
});
