// SKILL.md of is-this-backtest-lambo-or-lada and what its scripts expect from it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SKILL_VERSION } from "../skills/is-this-backtest-lambo-or-lada/scripts/triage-verdict.mjs";

const skill = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "is-this-backtest-lambo-or-lada");
const md = readFileSync(join(skill, "SKILL.md"), "utf8");
const texts = [md, ...readdirSync(join(skill, "references")).map((f) => readFileSync(join(skill, "references", f), "utf8"))];

test("the skill's version is the one the verdict log records", () => {
  assert.equal(md.match(/^  version: "([^"]+)"$/m)[1], SKILL_VERSION);
});

test("step 7 names handover.json", () => {
  assert.match(md.slice(md.indexOf("### 7. Verdict"), md.indexOf("\n## ", md.indexOf("### 7. Verdict"))), /handover\.json/);
});

test("every script a command names is in the skill's own folder", () => {
  const named = texts.flatMap((t) => [...t.matchAll(/\$\{CLAUDE_SKILL_DIR\}\/([\w./-]+\.mjs)/g)].map((m) => m[1]));
  assert.ok(named.length >= 3);
  for (const n of named) assert.ok(!n.includes("..") && existsSync(join(skill, n)), n);
});

test("no command carries a name from the source: names go through names.json", () => {
  for (const t of texts) assert.doesNotMatch(t, /--author-label|--saved-backtest|"<(?:name|its name|author label)>"\s*(?:\\|\n)/);
  assert.match(md, /names\.json/);
});
