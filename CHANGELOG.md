# Changelog

## Unreleased

### Added

- **`is-this-filter-real` (new).** Tests whether an entry or skip filter on one field is a robust edge, a risk reducer or an in-sample fit. Builds on TradeBlocks 4.5: `find_predictive_fields` `method` (Spearman/Kendall), `filter_curve` `unit: "day"` for multi-entry blocks, risk objectives (`maxDrawdown`, `mar`, `sharpe`), `groupBy`/`bins` regime groups, `bestThreshold`, `perYear` and the selection-adjusted calendar-month block permutation with Holm across the fields of one request. The purpose (edge or risk reduction) is fixed first and decides the objective; `bestThreshold` is never adopted as the candidate. With TradeBlocks 4.6 the skill passes `minKeptFraction`, retries over-budget permutations with `maxIterationsThatFit`, and reports a permutation that cannot reject (`permutation_cannot_reject`, smallest Holm value `k / (iterations + 1)` ≥ 0.05) as not run at sufficient power, naming the configurable work limits. Adds the plateau rule on the threshold sweep, a `suggest_filters` cross-check, single-day dependence and a chronological out-of-sample split, and an evidence-limited PASS/WARN/FAIL verdict. Charts are described as views; clients that can draw charts draw them, others can run the optional `scripts/render_charts.py` (Python, matplotlib) or show tables.
- **Shared reference `optimize/references/plateau-and-verdict.md`.** The plateau rule and evidence-limited verdict language, now linked by both `is-this-optimum-real` and `is-this-filter-real`.
- **`vrp-daily` (new).** Computes the daily volatility risk premium of 0DTE options from option quotes in TradeBlocks (or an OO straddle block): ATM straddle IV, RV and VRP; model-free downside, upside and total VRP (also in variance form); BKM moment premia; leg VRP; range RV and log form. Single mode at a chosen entry time, or multi mode over 26 entries per day with tau or equal weighting. The agent states the setup and asks the user to confirm before computing; it ranks no variant. Preflight checks every input; the result is imported with `import_daily_dataset` with lookahead-safe timing. A rerun reuses earlier rows only if every setting is unchanged, and a trading day is never computed before its close. Getting the input data usually needs paid access. Python script with unit tests. Contributed by [@carstenf](https://github.com/carstenf) (#21).
- **`option-archive-import` (new).** Loads 1-minute option quotes from a local Parquet day-file archive into TradeBlocks with the server's `import_option_archive` tool (TradeBlocks 4.6+): agrees the selection (ticker root, existing days), runs a dry run, imports until nothing remains and checks the result. `scripts/thetadata_dump.py` builds such an archive from ThetaData (0DTE or full chain, resumable; Python 3.12+). It never records unfinished days. Every run names the days that are empty or incomplete and exits with 1 while there are any; `--retry-empty` fetches them again and never drops an expiration already saved. Check that your data licence allows keeping the data. Contributed by [@carstenf](https://github.com/carstenf) (#22).
- **`is-this-backtest-lambo-or-lada` (new).** Triage of a third-party options strategy from a saved Option Omega backtest or a description: **continue**, **reject** or **unclear** from ten fixed checks C1-C10 (fidelity to the source, sample, expiry calendar, the gate against the naive version, top days, stress windows, 2x slippage, start date, stop neighbours, decline over the years) on the user's own base costs. All thresholds are in `thresholds.json`; they are draft values, not calibrated on real strategies. SPX, or another underlying with its own base cost scenario (refused otherwise).
  - Scripts in the skill folder compute the checks, not the model: `triage-config.mjs` checks the local config, `triage-run-request.mjs` writes the runs and their Option Omega settings, `triage-verdict.mjs` applies the thresholds and writes the summary, one log line and `handover.json`.
  - The skill runs the backtests through the official Option Omega MCP connector after the user's ok, captures them with `oo-capture` and imports them into one block. It ships no costs of its own, only a labelled example scenario used after the user confirms it. Names from the source never reach a command line or a query.
  - Requires TradeBlocks 4.8.0; C10 and the intervals per trade need a later version with `get_trade_inference`; without it C10 is listed as not tested. On an older server the checks that need its tools are reported as not run.
  - C3 leaves out rule days on which no trade could be opened, where TradeBlocks reports them (`impossibleRuleDays`).
  - `get_trade_inference` gives the net gain per trade with a 95 % interval and the trend for C10. `triage-overview.mjs` writes an overview and the data of two pictures; `render_overview.py` (optional, matplotlib) draws them.
  - C5 leaves out fewer best days in a record with fewer than 400 closing days. A strategy that already is its own naive version is held against zero in C4.
  - Optional second stage (`triage-stage2.mjs`, `references/stage2.md`): C11 fills against stored option quotes, C12 the gain without the market's direction, C13 more than luck in choosing the settings (at most two Option Omega optimizations and one backtest, after the user's ok). For information only, it shows the largest drawdown beside the naive version's and the weekdays the author leaves out. One verdict and one overview for both stages; what cannot be tested is named and changes nothing. C13's limits were set on synthetic strategies (`thresholds.json`).
  - The summary says that it is not advice, and its hint after a failed gate reports the naive version's result instead of suggesting to trade it. Contributed by [@carstenf](https://github.com/carstenf) (#26).

### Fixed

- **`dc-analysis` checks when a field was knowable before proposing an entry filter.** Closing VIX, VIX change during the trade, and other exit or holding-period fields remain available for retrospective diagnosis.

## 4.0.2

### Fixed

- **`oo-capture` retains OO's optional trade-log values.** Both `verify` and `combine` now write Opening VIX, Closing VIX, Gap, Movement, Max Profit and Max Loss. Values keep OO export units: VIX levels, underlying-price points for Gap/Movement, and percentage points for Max Profit/Loss (not dollars or fractional returns). Zero and negative values are preserved without rounding. Missing fields and null cells are empty, which TradeBlocks loads as absent; invalid non-numeric values refuse publication with `INVALID_TRADE`.
- Headers and units are checked against a public real OO CSV export, with a round-trip through TradeBlocks 4.6.1's actual block-loader. The pinned server package is a development-only test dependency; the plugin still requires a separately installed server and never calls OO from TradeBlocks.

### Updating and repairing existing blocks

Update with `/plugin marketplace update tradeblocks-skills`, then `/plugin update tradeblocks@tradeblocks-skills`. Restart Claude Code to load the new plugin.

For a retained capture, rerun `verify` with the same `--strategy` if one was chosen, then import the rebuilt CSV as a new block. Rerun `combine` for a comparison. Updating alone does not repair previously imported blocks. If the raw capture is gone, capture again or import OO's own CSV export.

## 4.0.1

Released with [TradeBlocks 4.6.1](https://github.com/tradeblocks-org/tradeblocks/blob/master/releases/v4.6.1.md). Thanks to Amy in the Discord for the report and the TSLA repro.

### Fixed

- **`oo-capture` keeps each trade's underlying.** In 4.0.0, `oo-capture` read OO's per-trade `underlying` but never wrote it to `tradelog.csv`. TradeBlocks reads a trade's ticker from an `Underlying` column. Without one, it assumed SPX and said nothing, so a captured TSLA or GLD backtest or portfolio was imported as SPX. P/L, trade counts and strategies were right, but everything joined to market data was matched against SPX: VIX, regime, enrichment, and the market fields used in filter analysis.

  `tradelog.csv` (from `verify` and `combine`) now ends with an `Underlying` column holding OO's per-trade `underlying`. A trade whose OO `underlying` is missing or blank is refused with `INVALID_TRADE`.

### Who is affected

Anyone who imported a 4.0.0 capture of a non-SPX backtest or portfolio. SPX captures were matched to the correct market data and need no repair.

### Repairing an existing capture

Updating the plugin or TradeBlocks does not fix a block that was already imported. Repair each affected capture:

1. Update this plugin to 4.0.1, and TradeBlocks to 4.6.1 or later.
2. Run `verify` again on the saved capture, with the same `--strategy` if you chose one. A 4.0.0 capture keeps OO's raw responses, so this rebuilds `tradelog.csv` with the `Underlying` column.
3. Import the new `tradelog.csv` as a new block, then delete the old one.

If the capture was deleted, capture the backtest or portfolio again.

### TradeBlocks server compatibility

TradeBlocks 4.0.0 and later already read the `Underlying` column. Use 4.6.1 or later: when a trade has no ticker, its market-joined tools warn that they assumed SPX, which flags any old block you have not repaired yet.

## 4.0.0

Released with [TradeBlocks 4.0.0](https://github.com/tradeblocks-org/tradeblocks/blob/master/releases/v4.0.0.md) and Option Omega's MCP server. The plugin version now follows TradeBlocks' major version. Existing installs pinned to 1.0.0 update to this release.

### Option Omega

TradeBlocks never calls Option Omega. Install both MCP servers, TradeBlocks and OO's, in Claude Code, then install this plugin.

- **`oo-capture` (new).** `/tradeblocks:oo-capture` saves OO's responses for a saved OO backtest, saved portfolio or run to disk exactly as OO returned them, verifies them, writes `tradelog.csv` and `dailylog.csv` from them, and imports both into one TradeBlocks block. Verification requires complete paging in one fixed sort and OO's headline trade count and net profit to the cent. For a portfolio, every member's count and net profit must match OO's `strategyResults`. The block holds the trade log and OO's marked daily equity curve (the whole book for a portfolio). A run whose OO headline reports no date range has no curve: it is imported with its verified trades only, and the capture says the marked curve is missing. Trades are named so a captured block matches the live reporting log, and portfolio trades are labelled by member. OO's own `profitPercentage` becomes the trade's `P/L %`, and the `Legs` cell is OO's own leg text. Captures are kept under `${XDG_DATA_HOME:-~/.local/share}/tradeblocks/oo-captures/` until you remove them with the skill's `list`/`delete` commands. `stop` survives an interrupted call.
- **`is-this-optimum-real` (new).** Tests an OO optimizer winner against a stable-region centre. It captures each scratch run separately and combines the verified trades under distinct strategies in one trade-only block for a paired best-minus-centre test.
- **Supported.** Claude Code only, with TradeBlocks running locally over stdio. Capture runs through the plugin's `PostToolUse` hook and `scripts/oo-capture.mjs`, so a manually copied skill folder cannot capture. Capture is not supported with TradeBlocks' Docker image or HTTP mode, or in other clients.
- **Fallback.** Everywhere else, export the trade log and optionally the daily log as CSV from OO and import both with one TradeBlocks `import_csv` call using `dailyLogPath`.
- **Verified against OO staging.** The capture reads OO's 2026-09-29 trade-log table (`tradeColumns` plus `trades` rows) by column name, and refuses an unrecognised or missing column by name. It was verified against OO's staging MCP server with a saved backtest of 191 trades, a saved portfolio of 237 trades with three members, and a scratch run of 24 trades. It has not been re-verified against OO's production MCP server.

### TradeBlocks server compatibility

Use TradeBlocks 4.0.0 or later. With an older server:

- `import_csv` has no `dailyLogPath`, so a capture imports trades only and says OO's marked curve is missing. The skills check the running server's schema before using that option.
- OO's `P/L %` is ignored and recomputed.

### Other changes

- The `market-data` skill and the README name only registered TradeBlocks tools.
- Every reference points at `tradeblocks-org/tradeblocks-skills`, and the README says the TradeBlocks MCP server is installed separately.
- CI validates the plugin and marketplace manifests, every listed skill, relative Markdown links and the tests on every pull request and push to `main`.
