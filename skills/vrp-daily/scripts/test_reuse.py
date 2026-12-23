"""Tests of which days are computed and reused: rows in --out are reused only when every setting is the one
they were computed with, and a trading day is computed only after its close.

Run: python3 -m unittest discover -s scripts"""
import contextlib
import csv
import datetime as dt
import io
import json
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import vrp_daily as v  # noqa: E402
import test_vrp_daily as base  # noqa: E402

DAY = "2024-03-04"


class ReuseTest(base.DbCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        con = cls.duckdb.connect(cls.db)                  # multi mode also reads high and low
        for col in ("high", "low"):
            con.execute(f"ALTER TABLE market.spot ADD COLUMN {col} DOUBLE")
        con.execute("UPDATE market.spot SET high = greatest(open, close), low = least(open, close)")
        con.close()

    def setUp(self):
        self.out = os.path.join(self.tmp.name, self.id().rsplit(".", 1)[-1] + ".csv")
        self.args = ["--market-db", self.db, "--entry", "09:45", "--from", DAY, "--to", DAY, "--out", self.out]

    def run_vrp(self, *extra, args=None):
        """(exit code, stdout, stderr); a refusal ends in SystemExit(2)."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = v.main((args or self.args) + list(extra))
            except SystemExit as e:
                code = e.code
        return code, out.getvalue(), err.getvalue()

    def rows(self):
        with open(self.out, newline="") as fh:
            return list(csv.DictReader(fh))

    def content(self):
        with open(self.out, "rb") as fh:
            return fh.read()

    def first_run(self):
        code, _, err = self.run_vrp()
        self.assertEqual(code, 0, err)
        self.assertEqual(len(self.rows()), 1)

    def test_same_settings_reuse_the_rows(self):
        self.first_run()
        before = self.content()
        code, text, _ = self.run_vrp()
        self.assertEqual(code, 0)
        self.assertIn("0 new", text)
        self.assertEqual(self.content(), before)

    def test_changed_setting_is_refused_and_named(self):
        self.first_run()
        before = self.content()
        for name, extra in (("wings", ["--wings", "slope"]), ("wings", ["--wings", "trunc"]),
                            ("center", ["--center", "forward"]), ("rate", ["--rate", "0.5"]),
                            ("entry", ["--entry", "09:32"]), ("date_from", ["--from", "2024-03-01"]),
                            ("date_to", ["--to", "2024-03-06"]), ("rv_freq", ["--rv-freq", "1m"]),
                            ("ln", ["--ln"])):
            with self.subTest(setting=name, extra=extra):
                code, _, err = self.run_vrp(*extra)
                self.assertEqual(code, 2)
                self.assertIn(name, err)
                self.assertIn("--force", err)
                self.assertEqual(self.content(), before)

    def test_changed_source_is_refused(self):
        self.first_run()
        atm, puts, calls = self.prices
        tl = self.tradelog("source.csv", {DAY: (atm, puts, calls)})
        code, _, err = self.run_vrp("--tradelog", tl)
        self.assertEqual(code, 2)
        self.assertIn("tradelogs", err)

    def test_force_recomputes_and_records_the_new_settings(self):
        self.first_run()
        flat = float(self.rows()[0]["iv_mf"])
        code, _, err = self.run_vrp("--wings", "trunc", "--force")
        self.assertEqual(code, 0, err)
        self.assertLess(float(self.rows()[0]["iv_mf"]), flat)
        self.assertEqual(self.run_vrp("--wings", "trunc")[0], 0)      # now the recorded settings
        self.assertEqual(self.run_vrp()[0], 2)                        # the first ones no longer are

    def test_file_without_a_record_is_refused(self):
        self.first_run()
        os.remove(self.out + ".settings.json")
        code, _, err = self.run_vrp()
        self.assertEqual(code, 2)
        self.assertIn("--force", err)

    def test_file_changed_after_the_record_is_refused(self):
        self.first_run()
        with open(self.out, "a") as fh:
            fh.write("\n")
        self.assertEqual(self.run_vrp()[0], 2)

    def test_multi_output_is_not_reused_by_a_single_run(self):
        multi = ["--market-db", self.db, "--mode", "multi", "--weight", "tau", "--out", self.out]
        self.assertEqual(self.run_vrp(args=multi)[0], 0)
        with open(self.out + ".settings.json") as fh:
            self.assertEqual(json.load(fh)["settings"]["mode"], "multi")
        code, _, err = self.run_vrp()
        self.assertEqual(code, 2)
        self.assertIn("mode", err)

    def at(self, *utc):
        return mock.patch.object(v, "utc_now", lambda: dt.datetime(*utc, tzinfo=dt.timezone.utc), create=True)

    def test_day_is_refused_until_the_close(self):
        multi = ["--market-db", self.db, "--mode", "multi", "--weight", "tau", "--from", DAY, "--out", self.out]
        with self.at(2024, 3, 4, 20, 59):                             # 15:59 in New York, all bars already there
            for args in (self.args, self.args + ["--force"], self.args + ["--check"], multi):
                code, _, err = self.run_vrp(args=args)
                self.assertEqual(code, 2)
                self.assertIn("not over", err)
                self.assertFalse(os.path.exists(self.out))
        with self.at(2024, 3, 4, 21, 0):
            self.assertEqual(self.run_vrp()[0], 0)

    def test_unfinished_day_is_left_out_named_and_added_later(self):
        atm, puts, calls = self.prices
        tl = self.tradelog("two.csv", {d: (atm, puts, calls) for d in (DAY, "2024-03-06")})
        args = ["--market-db", self.db, "--tradelog", tl, "--entry", "09:45", "--from", DAY, "--out", self.out,
                "--allow-gaps"]
        with self.at(2024, 3, 6, 20, 30):
            code, _, err = self.run_vrp(args=args)
        self.assertEqual((code, [r["date"] for r in self.rows()]), (0, [DAY]))
        self.assertIn("2024-03-06", err)
        code, text, err = self.run_vrp(args=args)
        self.assertEqual((code, [r["date"] for r in self.rows()]), (0, [DAY, "2024-03-06"]))
        self.assertIn("1 new", text)
        self.assertNotIn("not over", err)

    def test_first_unfinished_day(self):
        for utc, day in (((2024, 3, 4, 20, 59), "2024-03-04"), ((2024, 3, 4, 21, 0), "2024-03-05"),
                         ((2024, 3, 5, 3, 0), "2024-03-05"),          # still the evening of 4 March in New York
                         ((2024, 7, 1, 19, 59), "2024-07-01"),        # 15:59 in summer time
                         ((2024, 7, 1, 21, 0), "2024-07-02")):
            with self.subTest(utc=utc), self.at(*utc):
                self.assertEqual(v.first_unfinished_day(), day)

    def test_preflight_only_ignores_the_old_file(self):
        self.first_run()
        self.assertEqual(self.run_vrp("--wings", "slope", "--check")[0], 0)


if __name__ == "__main__":
    unittest.main()
