// The fill audit covers only trades inside the quote range; the rest is listed not checked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { startedCase, graded, STRONG } from "./dd-helpers.mjs";
import { toolAudit, toolTrade } from "./dd-fill-helpers.mjs";

const plannedCase = () => {
  const c = startedCase();
  assert.equal(c.pl.code, 0, c.pl.text);
  return c;
};
// the tool draws the sample inside the quote range (a trade outside it is the tool's matter, no refusal)
const audit = (over = {}) => toolAudit([toolTrade("worstDay", { dateOpened: "2021-05-07", dateClosed: "2021-05-14" }), toolTrade("bestDay", { dateOpened: "2023-10-06", dateClosed: "2023-10-13" })],
  { quoteRange: { from: "2019-03-01", through: "2024-12-31" }, tradesInRecord: 400, ...over });
const withAudit = (fa) => { const res = STRONG(); res.step3 = { fillAudit: fa }; return res; };

test("fill audit: trades outside the quote range are listed not checked with their share", () => {
  const { g, grade, page1 } = graded(plannedCase(), { res: withAudit(audit()) });
  assert.equal(g.code, 0, g.text);
  const n = grade.notRun.find((x) => x.item === "fillAuditNotChecked");
  assert.match(n.reason, /100 of 400 trades \(25\.0%\) lie outside the quote range 2019-03-01 to 2024-12-31: not checked/);
  assert.match(page1, /fillAuditNotChecked/);
});

test("fill audit shape: counts, range and sample are required; no audit is listed not run", () => {
  for (const [fa, why] of [
    [audit({ tradesInQuoteRange: 500 }), /inside <= record/],
    [audit({ quoteRange: { from: "2019-03-01" } }), /quoteRange needs from and through/],
    [audit({ sample: [] }), /counts.sampled 2, counts.artifacts 0 but 0 sampled trades/],
  ]) assert.match(graded(plannedCase(), { res: withAudit(fa) }).g.text, why);
  const { grade } = graded(plannedCase(), { res: STRONG() });
  assert.ok(grade.notRun.some((x) => x.step === 3 && x.item === "fillAudit"));
  const all = graded(plannedCase(), { res: withAudit(audit({ tradesInQuoteRange: 400 })) }).grade;
  assert.ok(!all.notRun.some((x) => x.item === "fillAuditNotChecked"));
});
