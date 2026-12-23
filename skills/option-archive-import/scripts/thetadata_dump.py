#!/usr/bin/env python3
"""Dump ThetaData 1-minute option quotes into a local Parquet archive, one file per root and day.

  <out>/<ROOT>/0dte/<YYYY>/<YYYY-MM-DD>.parquet    --mode 0dte: only the expiration that expires that day
  <out>/<ROOT>/chain/<YYYY>/<YYYY-MM-DD>.parquet   --mode chain: every expiration quoted that day

Both modes work on a ThetaData VALUE subscription (bulk requests by expiration; single-contract
requests need STANDARD). VALUE allows 2 concurrent requests, which are used inside one session.
Resumable: <out>/<ROOT>/manifest_<mode>.jsonl lists finished days; the last line of a day counts. Today
(New York) and later days are never fetched or recorded. A day without quotes is recorded as closed
(exchange holiday), no_expiration (0dte mode: nothing expires that day) or, if neither is certain, no_data.
Every run names the no_data and partial days in its range and exits with 1 while there are any;
--retry-empty asks for them again, and for the no_expiration days to be safe.
If a request for one expiration fails or is refused, the whole day fails: it is not recorded, the exit code is 1 and the next run tries it again. If the server lists
an expiration but has no data for it, the day is saved as partial with the missing expirations in the
manifest; the exit code is 1 and --retry-empty fetches the day again. A retry adds to the saved file: for each
expiration it keeps whichever version has more rows. ThetaData allows one session
per account, so nothing else (e.g. a TradeBlocks ThetaData provider) may use the account while this runs.
Check that your ThetaData licence allows you to keep the data, above all after the subscription ends.

Measured on VALUE for SPXW: 0dte ~15 s and ~0.5 MB per day; chain ~4-8 M rows, 15-40 MB and
~4-5 minutes per day (one request per expiration; a single expiration='*' stream was reset
by the server regularly).

Requires: Python 3.12+ and pip install thetadata polars   (API key in THETADATA_API_KEY or --key-file)
The key file holds a line THETADATA_API_KEY=<key>, or nothing but the key; other lines are never sent.
Example:  thetadata_dump.py --out ~/option-archive --root SPXW --mode 0dte --from 2020-01-01 --to 2026-10-16
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path


def log(*a):
    print(dt.datetime.now().strftime("%H:%M:%S"), *a, flush=True)


class NoAccess(Exception):
    pass


class Refused(Exception):
    """The server called the request invalid. That is not the same as having no data."""


def out_path(out, root, mode, day):
    return Path(out) / root / mode / str(day.year) / f"{day.isoformat()}.parquet"


def read_key(path):
    """The key from a THETADATA_API_KEY=<key> line, or from a file that holds only the key. Never guesses:
    a wrong guess would send another secret to the server. The message does not show the content."""
    lines = [x.strip() for x in Path(path).read_text(encoding="utf-8-sig").splitlines()]
    lines = [x for x in lines if x and not x.startswith("#")]
    named = [m[1] for m in (re.match(r"(?:export\s+)?THETADATA_API_KEY\s*=\s*(.*)", x) for x in lines) if m]
    value = named[0] if named else lines[0] if len(lines) == 1 and "=" not in lines[0] else ""
    m = re.fullmatch(r"""(["']?)([^\s"'#]+)\1(?:\s+#.*)?""", value)
    if not m:
        sys.exit(f"no usable key in {path}: it needs a line THETADATA_API_KEY=<key>, or nothing but the key")
    return m[2]


def exchange_today(now=None):
    """Today's date in New York. UTC-5 all year: in summer the day changes at 01:00, never too early."""
    return ((now or dt.datetime.now(dt.timezone.utc)) - dt.timedelta(hours=5)).date()


def weekdays(start, end):
    d, days = start, []
    while d <= end:
        if d.weekday() < 5:
            days.append(d)
        d += dt.timedelta(days=1)
    return days


def retry(fn, label, no_data_error, tries=5):
    for k in range(tries):
        try:
            return fn()
        except no_data_error:
            return None
        except Exception as e:  # network or server hiccup
            msg = str(e)
            if "PERMISSION_DENIED" in msg:
                raise NoAccess(msg[:300]) from None
            if "INVALID_ARGUMENT" in msg:
                raise Refused(f"{label}: {msg[:200]}") from None
            log(f"  retry {k + 1} {label}: {type(e).__name__}: {msg[:150]}")
            time.sleep(15 * (k + 1))
    raise RuntimeError(f"giving up {label}")


def expiration_dates(df):
    return sorted({str(x)[:10] for x in df["expiration"].to_list()}) if df is not None else []


def nothing_expires(c, nde, root, day):
    """True only if the root's list of all expirations spans the day and does not name it. The contracts quoted
    that day cannot answer this: an expiration whose quotes are missing is absent from them too."""
    try:
        exps = expiration_dates(retry(lambda: c.option_list_expirations(root), f"{root} expirations", nde))
    except Refused:
        return False
    return bool(exps) and exps[0] < day.isoformat() < exps[-1] and day.isoformat() not in exps


def exchange_closed(c, nde, day):
    """True only if the server's calendar clearly says so."""
    try:
        schedule = retry(lambda: c.calendar_on_date(day), f"{day} calendar", nde)
    except Refused:
        return False
    return schedule is not None and schedule["type"].to_list() == ["full_close"]


def why_no_quotes(c, nde, root, day, mode):
    """Status of a day without quotes. "closed" (exchange holiday) and "no_expiration" (0dte mode: nothing
    expires that day) are complete. Anything unclear is "no_data", which counts as a gap."""
    if exchange_closed(c, nde, day):
        return "closed"
    if mode == "0dte" and nothing_expires(c, nde, root, day):
        return "no_expiration"
    return "no_data"


def fetch_day(c, pl, nde, root, day, mode):
    """(quotes or None, listed expirations without data). Raises if any expiration could not be fetched."""
    q = lambda exp: c.option_history_quote(root, expiration=exp, interval="1m", date=day, strike="*", right="both")
    if mode == "0dte":
        try:
            return retry(lambda: q(day), f"{root} {day}", nde), []
        except Refused:
            if why_no_quotes(c, nde, root, day, mode) == "no_data":
                raise
            return None, []
    exps = expiration_dates(retry(lambda: c.option_list_contracts("quote", day, symbol=root), f"{root} {day} list", nde))
    parts, missing = [], []
    with ThreadPoolExecutor(max_workers=2) as ex:
        futs = {ex.submit(retry, lambda e=e: q(dt.date.fromisoformat(e)), f"{root} {day} exp {e}", nde): e for e in exps}
        for f in as_completed(futs):
            df = f.result()  # a give-up fails the whole day; it is retried on the next run
            if df is not None and df.height:
                parts.append(df)
            else:
                missing.append(futs[f])
    if missing and not parts:
        if exchange_closed(c, nde, day):
            return None, []
        raise RuntimeError(f"{len(missing)} expiration(s) listed, but no data for any of them")
    return (pl.concat(parts, how="vertical_relaxed") if parts else None), sorted(missing)


def keep_saved(pl, new, path):
    """new plus what the saved day file has more of: per expiration the version with more rows wins."""
    old, exp = pl.read_parquet(path), pl.col("expiration").cast(pl.String).str.slice(0, 10)
    if new is None or not new.height:
        return old
    rows = lambda df: dict(df.group_by(exp.alias("exp")).len().iter_rows())
    fetched = rows(new)
    keep = [e for e, n in rows(old).items() if n > fetched.get(e, 0)]
    return pl.concat([new.filter(~exp.is_in(keep)), old.filter(exp.is_in(keep))], how="vertical_relaxed")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True)
    ap.add_argument("--root", default="SPXW")
    ap.add_argument("--mode", choices=["0dte", "chain"], default="0dte")
    ap.add_argument("--from", dest="frm", required=True)
    ap.add_argument("--to", required=True)
    ap.add_argument("--key-file", help="file with a line THETADATA_API_KEY=<key>, or nothing but the key")
    ap.add_argument("--retry-empty", action="store_true", help="also ask again for days recorded without data, without an expiration or as partial")
    a = ap.parse_args(argv)

    import polars as pl
    from thetadata import ThetaClient
    from thetadata.errors import NoDataFoundError

    key = read_key(a.key_file) if a.key_file else os.environ.get("THETADATA_API_KEY")
    if not key:
        sys.exit("set THETADATA_API_KEY or pass --key-file")
    manifest = Path(a.out) / a.root / f"manifest_{a.mode}.jsonl"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    lines = manifest.read_text().splitlines() if manifest.exists() else []
    have = {e["date"]: e for e in map(json.loads, filter(str.strip, lines))}  # the last entry of a day counts
    done = {d for d, e in have.items() if not (a.retry_empty and e["status"] in ("no_data", "partial", "no_expiration"))}
    wanted = weekdays(dt.date.fromisoformat(a.frm), dt.date.fromisoformat(a.to))
    today = exchange_today()
    days = [d for d in wanted if d < today and d.isoformat() not in done]
    if wanted and wanted[-1] >= today:
        log(f"leaving out {today} and later: these days are not over yet; run again afterwards")
    log(f"{len(days)} days to fetch ({a.root}, {a.mode})")
    c = ThetaClient(api_key=key, dataframe_type="polars")
    failed = 0
    for i, day in enumerate(days, 1):
        t0 = time.time()
        try:
            df, missing = fetch_day(c, pl, NoDataFoundError, a.root, day, a.mode)
            before, p = have.get(day.isoformat(), {}), out_path(a.out, a.root, a.mode, day)
            if before.get("rows") and p.exists():
                df = keep_saved(pl, df, p)
                got = {str(x)[:10] for x in df["expiration"].unique().to_list()}
                missing = sorted((set(missing) | set(before.get("missing", []))) - got)
            rows = df.height if df is not None else 0
            status = ("partial" if missing else "ok") if rows else why_no_quotes(c, NoDataFoundError, a.root, day, a.mode)
        except NoAccess as e:
            sys.exit(f"no access for {a.root} {day} on this subscription: {e}")
        except Exception as e:
            failed += 1
            log(f"[{i}/{len(days)}] {day} FAILED {type(e).__name__}: {str(e)[:200]}")
            continue
        entry = {"date": day.isoformat(), "rows": rows, "status": status, "fetch_s": round(time.time() - t0, 1)}
        if missing:
            entry["missing"] = missing
        if rows:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            df.write_parquet(tmp, compression="zstd", compression_level=9, statistics=True)
            os.replace(tmp, p)  # a retry never leaves a damaged file in place of a good one
            entry.update(bytes=p.stat().st_size,
                         contracts=df.select(["expiration", "strike", "right"]).n_unique())
        have[entry["date"]] = entry
        with manifest.open("a") as f:
            f.write(json.dumps(entry) + "\n")
        log(f"[{i}/{len(days)}] {day} {entry['status']} {entry['rows']:,} rows {entry['fetch_s']}s")
    # every recorded gap in the requested range, also from earlier runs
    gaps = {s: [d.isoformat() for d in wanted if have.get(d.isoformat(), {}).get("status") == s] for s in ("no_data", "partial")}
    if gaps["no_data"]:
        log(f"{len(gaps['no_data'])} day(s) without data: {', '.join(gaps['no_data'])}")
    if gaps["partial"]:
        log(f"{len(gaps['partial'])} day(s) partial: {', '.join(gaps['partial'])}; missing expirations are in {manifest}")
    if any(gaps.values()):
        log("the archive has gaps on these days; --retry-empty fetches them again")
    log(f"done, {failed} failed day(s){' - re-run to retry' if failed else ''}")
    return 1 if failed or any(gaps.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
