// The head of an audit_fills answer for the fixture's realistic role block, and a whole answer as the
// tool gives it. Not a test file.
import { thresholds, ROLES } from "./dd-helpers.mjs";

const F = thresholds.steps["3"].fillAudit;
export const AUDIT_ID = { blockId: "syn-author_base", strategy: ROLES.author_base, artifactThresholds: { widthOverMid: F.artifact.widthOverMid, midJump: F.artifact.midJump },
  sampleRule: { seed: F.seed, random: F.random, worstDays: F.worstDays, bestDays: F.bestDays }, tolerancePerShare: F.tolerancePerShare };

/** An audit_fills answer over `sample` (trades with legsQuoted and artifacts as the tool sets them); counts follow the sample. */
export const toolAudit = (sample, over = {}) => ({ ...AUDIT_ID, underlying: "SPX", quotePartitions: ["SPX"], quoteRange: { from: "2019-01-02", through: "2024-12-31" },
  tradesInRecord: 300, tradesInQuoteRange: 300, sample,
  counts: { sampled: sample.length, quoted: sample.filter((t) => t.legsQuoted).length, notQuoted: sample.filter((t) => !t.legsQuoted).length, artifacts: sample.filter((t) => t.artifacts?.length).length },
  ...over });

/** One sampled trade as the tool answers it. */
export const toolTrade = (drawnAs = "random", over = {}) => ({ dateOpened: "2022-11-04", timeOpened: "10:00:00", dateClosed: "2022-12-02", drawnAs: [].concat(drawnAs), legsQuoted: true, pl: 1000, artifacts: [], ...over });
