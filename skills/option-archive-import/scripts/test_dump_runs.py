"""Whole runs of thetadata_dump.py against a stand-in client: no network, no ThetaData account.

Needs polars and pytest. Run: python -m pytest scripts/"""
import datetime as dt
import json
import os
import re
import sys
import types

import pytest

pl = pytest.importorskip("polars")
sys.path.insert(0, os.path.dirname(__file__))
import thetadata_dump as td  # noqa: E402

MON, TUE, WED = "2025-03-10", "2025-03-11", "2025-03-12"
SKILL = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "SKILL.md")


class NoData(Exception):
    pass


class Server:
    """answers[(day, expiration)] is a row count or an exception; a missing key means no data."""

    def __init__(self, answers):
        self.answers, self.asked, self.keys, self.schedule = answers, [], [], {}
        self.expirations = []                                 # every expiration the root ever had

    def client(self, api_key, dataframe_type):
        self.keys.append(api_key)
        return self

    def option_list_contracts(self, kind, day, symbol):
        exps = sorted(e for d, e in self.answers if d == day.isoformat())
        if not exps:
            raise NoData()
        return pl.DataFrame({"expiration": exps})

    def option_list_expirations(self, symbol):
        if isinstance(self.expirations, Exception):
            raise self.expirations
        return pl.DataFrame({"symbol": [symbol] * len(self.expirations), "expiration": self.expirations},
                            schema={"symbol": pl.String, "expiration": pl.String})

    def calendar_on_date(self, day):
        answer = self.schedule.get(day.isoformat(), "open")
        if isinstance(answer, Exception):
            raise answer
        return pl.DataFrame({"type": [answer], "open": [None], "close": [None]})

    def option_history_quote(self, root, expiration, interval, date, strike, right):
        key = (date.isoformat(), expiration.isoformat())
        self.asked.append(key)
        answer = self.answers.get(key, 0)
        if isinstance(answer, Exception):
            raise answer
        if not answer:
            raise NoData()
        return pl.DataFrame({"expiration": [key[1]] * answer, "strike": [float(i) for i in range(answer)],
                             "right": ["C"] * answer})


@pytest.fixture
def dump(tmp_path, monkeypatch):
    """dump(server, mode, from, to, *options) -> (exit code, last manifest entry per day, day files)."""
    monkeypatch.setenv("THETADATA_API_KEY", "env-key")
    monkeypatch.setattr(td.time, "sleep", lambda s: None)
    monkeypatch.setitem(sys.modules, "thetadata.errors", types.SimpleNamespace(NoDataFoundError=NoData))

    def run(server, mode, frm, to, *options):
        monkeypatch.setitem(sys.modules, "thetadata", types.SimpleNamespace(ThetaClient=server.client))
        code = td.main(["--out", str(tmp_path), "--mode", mode, "--from", frm, "--to", to, *options])
        manifest = tmp_path / "SPXW" / f"manifest_{mode}.jsonl"
        lines = manifest.read_text().splitlines() if manifest.exists() else []
        entries = {json.loads(x)["date"]: json.loads(x) for x in lines}
        files = {p.stem: pl.read_parquet(p).height for p in tmp_path.rglob("*.parquet")}
        return code, entries, files

    return run


# ---- days that are not over, and empty days

def test_today_and_later_are_neither_fetched_nor_recorded(dump, monkeypatch):
    monkeypatch.setattr(td, "exchange_today", lambda: dt.date.fromisoformat(TUE), raising=False)
    server = Server({(d, d): 3 for d in (MON, TUE, WED)})
    code, entries, files = dump(server, "0dte", MON, WED)
    assert (code, list(entries), files) == (0, [MON], {MON: 3})
    assert server.asked == [(MON, MON)]
    monkeypatch.setattr(td, "exchange_today", lambda: dt.date(2025, 3, 13))
    assert dump(server, "0dte", MON, WED)[2] == {MON: 3, TUE: 3, WED: 3}


def test_future_days_leave_no_trace_with_the_real_clock(dump):
    server = Server({})
    assert dump(server, "0dte", "2099-01-01", "2099-01-05") == (0, {}, {})
    assert server.asked == []


def test_exchange_today_follows_new_york_not_the_local_clock():
    at = lambda *a: td.exchange_today(dt.datetime(*a, tzinfo=dt.timezone.utc))
    assert at(2025, 1, 15, 4, 59) == dt.date(2025, 1, 14)     # 23:59 in New York
    assert at(2025, 1, 15, 5, 0) == dt.date(2025, 1, 15)
    assert at(2025, 7, 15, 3, 59) == dt.date(2025, 7, 14)     # 23:59 in New York, summer time


def test_empty_days_are_retried_on_request(dump):
    server = Server({})
    assert dump(server, "0dte", MON, MON)[1][MON]["status"] == "no_data"
    server.answers[(MON, MON)] = 3
    assert dump(server, "0dte", MON, MON)[2] == {}
    code, entries, files = dump(server, "0dte", MON, MON, "--retry-empty")
    assert (code, entries[MON]["status"], files) == (0, "ok", {MON: 3})
    asked = len(server.asked)
    dump(server, "0dte", MON, MON, "--retry-empty")           # the day now has data: nothing left to retry
    assert len(server.asked) == asked


@pytest.mark.parametrize("mode", ["0dte", "chain"])
def test_every_run_names_empty_days_until_they_are_filled(dump, capsys, mode):
    server = Server({(MON, MON): 3})
    for _ in range(2):                                        # the second run has nothing to fetch
        assert dump(server, mode, MON, TUE)[0] == 1
        last = capsys.readouterr().out.split("days to fetch")[1]
        assert f"without data: {TUE}" in last and MON not in last.split("without data")[1]
    assert dump(server, mode, MON, MON)[0] == 0               # only days in the requested range count
    server.answers[(TUE, TUE)] = 2
    assert dump(server, mode, MON, TUE, "--retry-empty")[0] == 0


def test_every_run_names_partial_days(dump, capsys):
    server = Server({(MON, MON): 3, (MON, WED): 0})
    for _ in range(2):
        assert dump(server, "chain", MON, MON)[0] == 1
        assert f"partial: {MON}" in capsys.readouterr().out


@pytest.mark.parametrize("mode", ["0dte", "chain"])
def test_exchange_holiday_is_closed_not_empty(dump, mode):
    server = Server({})
    assert dump(server, mode, MON, MON)[0] == 1               # recorded as empty before
    server.schedule[MON] = "full_close"
    code, entries, _ = dump(server, mode, MON, MON, "--retry-empty")
    assert (code, entries[MON]["status"]) == (0, "closed")
    server.schedule[MON] = "open"
    assert dump(server, mode, MON, MON, "--retry-empty")[1][MON]["status"] == "closed"      # not asked again


def test_holiday_with_listed_but_empty_expirations_is_closed(dump):
    server = Server({(MON, MON): 0, (MON, WED): 0})
    server.schedule[MON] = "full_close"
    code, entries, _ = dump(server, "chain", MON, MON)
    assert (code, entries[MON]["status"]) == (0, "closed")


@pytest.mark.parametrize("answer", ["open", "early_close", "something new", RuntimeError("INVALID_ARGUMENT"), NoData()])
def test_only_a_clear_full_close_counts_as_closed(dump, answer):
    server = Server({})
    server.schedule[MON] = answer
    code, entries, _ = dump(server, "0dte", MON, MON)
    assert (code, entries[MON]["status"]) == (1, "no_data")


def test_0dte_day_without_an_expiration_is_not_empty(dump):
    server = Server({(TUE, WED): 3})
    server.expirations = [MON, WED]
    for _ in range(2):
        code, entries, _ = dump(server, "0dte", TUE, TUE)
        assert (code, entries[TUE]["status"]) == (0, "no_expiration")


@pytest.mark.parametrize("expirations", [
    [MON, TUE, WED],                                          # something did expire: its quotes are missing
    [], [MON], [WED],                                         # the list says nothing about this day
    RuntimeError("INVALID_ARGUMENT"), NoData()])
def test_missing_quotes_are_a_gap_even_if_other_expirations_trade(dump, capsys, expirations):
    server = Server({(TUE, WED): 3})                          # the day's own contract list shows only Wednesday
    server.expirations = expirations
    for options in ([], [], ["--retry-empty"]):
        code, entries, _ = dump(server, "0dte", TUE, TUE, *options)
        assert (code, entries[TUE]["status"]) == (1, "no_data")
        assert f"without data: {TUE}" in capsys.readouterr().out
    server.answers[(TUE, TUE)] = 5
    assert dump(server, "0dte", TUE, TUE, "--retry-empty")[::2] == (0, {TUE: 5})


def test_retry_also_asks_again_for_days_without_an_expiration(dump):
    server = Server({})
    server.expirations = [MON, WED]
    assert dump(server, "0dte", TUE, TUE)[1][TUE]["status"] == "no_expiration"
    server.answers[(TUE, TUE)] = 5
    assert dump(server, "0dte", TUE, TUE, "--retry-empty")[::2] == (0, {TUE: 5})


# ---- expirations that fail

def test_refused_expiration_fails_the_chain_day(dump):
    server = Server({(MON, MON): 3, (MON, WED): RuntimeError("INVALID_ARGUMENT: bad request")})
    assert dump(server, "chain", MON, MON) == (1, {}, {})
    server.answers[(MON, WED)] = 2
    code, entries, files = dump(server, "chain", MON, MON)
    assert (code, entries[MON]["status"], files) == (0, "ok", {MON: 5})


def test_listed_expiration_without_data_makes_the_day_partial(dump):
    server = Server({(MON, MON): 3, (MON, WED): 0})
    code, entries, files = dump(server, "chain", MON, MON)
    assert (code, entries[MON]["status"], entries[MON]["missing"], files) == (1, "partial", [WED], {MON: 3})
    server.answers[(MON, WED)] = 2
    code, entries, files = dump(server, "chain", MON, MON, "--retry-empty")
    assert (code, entries[MON]["status"], files) == (0, "ok", {MON: 5})


def test_day_whose_listed_expirations_are_all_empty_fails(dump):
    assert dump(Server({(MON, MON): 0, (MON, WED): 0}), "chain", MON, MON) == (1, {}, {})


@pytest.mark.parametrize("monday, wednesday, saved, missing", [
    (0, 10, {MON: 3, WED: 10}, []),        # the saved expiration is gone, the missing one is there: keep both
    (1, 10, {MON: 3, WED: 10}, []),        # the saved expiration comes back shorter: keep the saved one
    (5, 10, {MON: 5, WED: 10}, []),        # both are better: take both
    (1, 0, {MON: 3}, [WED]),
    (5, 0, {MON: 5}, [WED])])
def test_retry_never_loses_a_saved_expiration(dump, tmp_path, monday, wednesday, saved, missing):
    server = Server({(MON, MON): 3, (MON, WED): 0})
    dump(server, "chain", MON, MON)
    server.answers.update({(MON, MON): monday, (MON, WED): wednesday})
    code, entries, _ = dump(server, "chain", MON, MON, "--retry-empty")
    df = pl.read_parquet(next(tmp_path.rglob("*.parquet")))
    assert dict(df.group_by("expiration").len().iter_rows()) == saved
    assert (entries[MON]["rows"], entries[MON].get("missing", [])) == (sum(saved.values()), missing)
    assert (code, entries[MON]["status"]) == ((1, "partial") if missing else (0, "ok"))


def test_expiration_no_longer_listed_stays_missing(dump):
    server = Server({(MON, MON): 3, (MON, WED): 0})
    dump(server, "chain", MON, MON)
    del server.answers[(MON, WED)]
    code, entries, files = dump(server, "chain", MON, MON, "--retry-empty")
    assert (code, entries[MON]["status"], entries[MON]["missing"], files) == (1, "partial", [WED], {MON: 3})


def test_refused_0dte_day_fails_only_if_something_expires_that_day(dump):
    refused = RuntimeError("INVALID_ARGUMENT: bad request")
    server = Server({(MON, MON): refused, (TUE, TUE): refused, (TUE, WED): 3})
    server.expirations = [MON, WED]                           # Tuesday: contracts trade, none expires
    code, entries, files = dump(server, "0dte", MON, TUE)
    assert (code, files) == (1, {})
    assert {d: e["status"] for d, e in entries.items()} == {TUE: "no_expiration"}


# ---- key file

def key_sent(dump, tmp_path, text):
    path = tmp_path / "key.txt"
    path.write_text(text, encoding="utf-8")
    server = Server({})
    dump(server, "0dte", MON, MON, "--key-file", str(path))
    return server.keys


@pytest.mark.parametrize("text", [
    "abc123", "abc123\n", "THETADATA_API_KEY=abc123", "THETADATA_API_KEY=abc123\nOTHER_SECRET=hunter2\n",
    "# note\nOTHER_SECRET=hunter2\nexport THETADATA_API_KEY = 'abc123'\n", "\ufeffTHETADATA_API_KEY=\"abc123\"  # mine\r\n"])
def test_only_the_key_is_read_from_the_key_file(dump, tmp_path, text):
    assert key_sent(dump, tmp_path, text) == ["abc123"]


@pytest.mark.parametrize("text", ["", "THETADATA_API_KEY=\n", "OTHER_SECRET=hunter2", "me@example.com\nhunter2\n"])
def test_unclear_key_file_is_refused_without_showing_it(dump, tmp_path, text):
    with pytest.raises(SystemExit) as stop:
        key_sent(dump, tmp_path, text)
    assert "THETADATA_API_KEY=" in str(stop.value)
    assert "hunter2" not in str(stop.value) and "example.com" not in str(stop.value)


# ---- what the skill tells the user

def test_skill_states_python_version_and_data_licence():
    text = open(SKILL, encoding="utf-8").read()
    assert "Python 3.12+" in next(x for x in text.splitlines() if x.startswith("compatibility:"))
    assert not re.search(r"Python 3\.(9|10|11)\b", text)
    assert "licence" in next(x for x in text.splitlines() if x.startswith("description:"))
    assert "licence" in text.split("## Building an archive")[1].split("## ")[0]
