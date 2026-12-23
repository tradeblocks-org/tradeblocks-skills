"""Tests of the rerun rule: rows in --out are reused only when every setting is the one they were computed with.

Run: python3 -m unittest discover -s scripts"""
import contextlib
import csv
import io
import json
import os
import sys
import unittest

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

    def test_preflight_only_ignores_the_old_file(self):
        self.first_run()
        self.assertEqual(self.run_vrp("--wings", "slope", "--check")[0], 0)


if __name__ == "__main__":
    unittest.main()
