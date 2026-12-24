// Shared by the triage tests: the names file of a run folder. Not a test file.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes the source's names to `folder`/names.json, as SKILL.md step 3 does, and returns the folder. */
export function named(folder, author, savedBacktest) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "names.json"), JSON.stringify({ author, savedBacktest }));
  return folder;
}
