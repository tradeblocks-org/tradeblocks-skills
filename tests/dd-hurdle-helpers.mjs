// the grade counts the step-2 cells itself, so a fixture that adds a sweep moves the hurdle
// N; P1 is then asked at that N. Not a test file.
export const PLUS_TP = 141; // PLAN's dte GRID (39 cells) + a 3-cell profitTarget sweep through the vendor cell (one shared)

/** The P1 answers of `r` with their DSR at 140 also given at `n` (the answer TradeBlocks gives when asked at n). */
export function atHurdle(r, n = PLUS_TP) {
  for (const k of ["raw", "excess", "excessCost2x"]) if (r.step1?.[k]?.dsr) r.step1[k] = { ...r.step1[k], dsr: { ...r.step1[k].dsr, [n]: r.step1[k].dsr[140] } };
  return r;
}
