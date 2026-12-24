// Shared by triage-run-request.mjs and triage-verdict.mjs: the shipped thresholds file and the
// rule sheet's form (fields, statuses, source description).

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const THRESHOLDS = join(dirname(fileURLToPath(import.meta.url)), "..", "thresholds.json");

/** Every script refuses with "REASON: detail". */
export function fail(reason, detail) {
  throw new Error(`${reason}: ${detail}`);
}

/**
 * The rule sheet's form: no unknown names, a known status each, every secondary field present
 * (n/a allowed). A core field missing from the sheet counts as assumed.
 */
export function validateRuleSheet(ruleSheet, c1) {
  if (!ruleSheet || typeof ruleSheet !== "object")
    fail("BAD_RULE_SHEET", "rule sheet missing");
  const known = [...c1.coreFields, ...c1.secondaryFields];
  // Unknown names first: a misspelt field is reported as such, not as missing.
  const unknown = Object.keys(ruleSheet).filter((f) => !known.includes(f));
  if (unknown.length > 0)
    fail("BAD_RULE_SHEET", `unknown fields: ${unknown.join(", ")}`);
  const missing = c1.secondaryFields.filter((f) => !(f in ruleSheet));
  if (missing.length > 0)
    fail("BAD_RULE_SHEET", `missing secondary fields: ${missing.join(", ")}`);
  for (const [field, entry] of Object.entries(ruleSheet)) {
    if (!["stated", "assumed", "n/a"].includes(entry?.status)) {
      fail(
        "BAD_RULE_SHEET",
        `field ${field} has status ${JSON.stringify(entry?.status)}`,
      );
    }
  }
}

export function requireSource(ruleSheet, source) {
  if (hasDescription(source)) return;
  const claimed = Object.entries(ruleSheet ?? {}).filter(([, e]) => e?.status !== "n/a").map(([f]) => f);
  if (claimed.length) fail("BAD_RULE_SHEET", `no source.description, but fields are marked stated or assumed: ${claimed.join(", ")}`);
}

export const hasDescription = (source) =>
  !!source &&
  ((typeof source.description === "string" &&
    source.description.trim() !== "") ||
    (typeof source.descriptionSha256 === "string" &&
      /^[0-9a-f]{64}$/.test(source.descriptionSha256)));
