# Second stage: three deeper questions

Only after **continue** or **unclear**, and only when the user wants it; stage 1 is complete without it. It asks what stage 1 leaves open and gives one verdict for both stages:

| Check | Question | Tool | Can end in |
|---|---|---|---|
| C11 | Do the fills match real option quotes? | `audit_fills` | caution |
| C12 | Is there a gain without the market's direction? | `get_benchmark_alpha` | caution |
| C13 | More than luck in choosing the settings? | `get_sharpe_inference` and Option Omega sweeps | caution; reject when most neighbour settings lose money |

Limits: `thresholds.json` → `stage2`. A tool the server lacks (all three are newer than TradeBlocks 4.8.0), missing data or a missing run makes its item **not tested**: it is named, never guessed, and does not change the verdict.

Two more lines are **for information** and never touch the verdict: the largest drawdown beside the naive version's (C4 and C13 count dollars only, so a filter that lowers the risk earns nothing there), and what the weekdays made that the author leaves out (choosing the best days is a choice luck can hide in, and no check covers it).

## Contents
- 1. Plan and ok
- 2. Two blocks with a daily log
- 3. Sweeps
- 4. TradeBlocks answers
- 5. Verdict and overview

## 1. Plan and ok

`node "${CLAUDE_SKILL_DIR}/scripts/triage-stage2.mjs" plan --run-folder "<run folder>"` writes `stage2-request.json`: the runs that need a block, the finished tool arguments (`calls`) and at most two sweeps of one setting each, two steps to both sides of the author's value (`optimizations.sweeps`; `skipped` names what cannot be swept and why; the stop is C9's).

Then ask **once**, both questions together:
- May the N sweeps run, and the one backtest on every weekday when `weekdays` is not `null`? Each sweep is one Option Omega optimization, both from the daily limits (`get_usage_limits`). Without a yes: none of them.
- How many variants did the author try, if he says so? Unknown is an answer (`null`; the script then assumes `defaultAuthorTrials`). Never count or estimate it yourself.

## 2. Two blocks with a daily log

C12 and C13 need the marked daily equity of the realistic run and of the naive run (none when the strategy is its own naive version), each in a block of its own; the block of stage 1 holds several runs and no daily log. No new backtest: capture each **saved** backtest (`blocks.*.savedBacktestId`) with [oo-capture](../../oo-capture/SKILL.md), equity curve included, with `--strategy "<label>"`, and import it with its `dailyLogPath`. An id that is `null`: find the backtest by its label with `list_backtests`. If a saved backtest is gone or has no daily log, C12 or C13's luck part is not tested.

## 3. Sweeps

For each entry of `optimizations.sweeps`, one after the other: check with `list_optimizer_parameters` on `optimizations.savedBacktestId` that the path is offered and its current value is the author's (else leave the sweep out), then `run_optimizer` with that id and `dimensions: [<dimension>]`, nothing else changed; poll `get_optimization_status`; read every cell with `get_optimization_results`. Keep the planned values: the script refuses any others, and a sweep whose cell at the author's value does not make the realistic run's net P&L.

**Every weekday.** With `weekdays` not `null`, run `all_days.settings.json` unchanged after the sweeps, save it as `weekdays.label`, capture it and import it into a block of its own under that label ([runs.md](runs.md)).

## 4. TradeBlocks answers

Pass `calls` unchanged, with the two block ids filled in. `get_benchmark_alpha` needs the underlying's daily bars for every session of `coverage` and the one before; when it names missing sessions, use the longest part of the record that has them as `coverage` (its answer carries the window, the overview shows it). Never import market data without the user's ok.

Write `<run folder>/stage2-results.json` ([../templates/stage2-results.json](../templates/stage2-results.json)):
- `authorTrials`: a number the author states, else `null`.
- `fillAudit`: the `audit_fills` answer; `sample` may be cut to the trades that have an entry in `artifacts` or a finding with `outsideQuotes: true`, each as answered.
- `alpha`, `sharpe`: the two answers unchanged.
- `sweeps`: the `get_optimization_results` answers unchanged; `sweepsNotRun` (the reason) when one or all did not run.
- `drawdowns`: `{ "realistic": …, "naive": … }`, the two `drawdown_attribution` answers for the arguments in `drawdowns` (no `naive` when the strategy is its own naive version).
- `weekdays`: the rows of `weekdays.sql` with the block id filled in; leave it out when `weekdays` is `null`.
- An answer that is missing: `{ "notRun": "<reason>" }`.

## 5. Verdict and overview

```
node "${CLAUDE_SKILL_DIR}/scripts/triage-stage2.mjs" verdict --run-folder "<run folder>" --log "<verdictLog from step 1>"
```

It writes `stage2.json`; `handover.json` stays as it is. Then run step 8 again: the overview now holds all checks and the verdict of both stages. After a rerun of step 7, plan the second stage again.

## Reading the result

- **C11** compares a sample (random trades, best and worst days); with fewer than 20 compared trades, or under half of the sample, it is not tested. "At a bad quote" is a fill while the quote was very wide or jumped; its gain may not have been there. Trades whose legs all expire are not compared, so a strategy held to expiry often ends as not tested.
- **C12** takes out the part of the daily gain that moves with the underlying (beta). It is not the gain without volatility risk.
- **C13, luck:** the chance that the best of N settings (N = the author's own tries, 100 when unknown) without any advantage over the naive version looks this good. It is not the chance that the strategy is luck; never say so. A caution is common: over 7 years a true advantage with an annual Sharpe of 1.5 passes in about 72 % of the cases, 1.0 in 26 %; short records rarely pass. Gains from few large winners pass somewhat too easily.
- **C13, neighbours:** settings next to the author's that lose money speak against him. Neighbours that gain prove little: they trade almost the same days, so a lucky setting has gaining neighbours too.
