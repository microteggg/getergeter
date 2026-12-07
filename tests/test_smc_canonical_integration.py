import csv
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine"))

import config  # noqa: E402
from smc_dashboard import analyze_symbol  # noqa: E402
from smc_prompt.trade_plan import build_trade_plan  # noqa: E402


def load_fixture(name):
    rows = []
    with (ROOT / "tests" / "fixtures_smc" / name).open(encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            t = int(datetime.fromisoformat(row["open_time"].replace("Z", "+00:00")).timestamp())
            rows.append({"t": t, "o": float(row["open"]), "h": float(row["high"]),
                         "l": float(row["low"]), "c": float(row["close"]),
                         "v": float(row["volume"])})
    return rows


class CanonicalIntegrationTests(unittest.TestCase):
    def test_vendored_canonical_files_match_manifest(self):
        for line in (ROOT / "CANONICAL_SHA256SUMS.txt").read_text(encoding="utf-8").splitlines():
            expected, rel = line.split(None, 1)
            got = hashlib.sha256((ROOT / rel).read_bytes()).hexdigest()
            self.assertEqual(got, expected, rel)

    def test_ai_is_locked_off_and_analysis_is_default(self):
        self.assertFalse(config.AI_ENABLED)
        self.assertEqual(config.AI_STATUS, "DISABLED_BY_DESIGN")
        self.assertEqual(config.SIGNAL_MODE, "analysis")

    def test_dual_entry_weights_are_preserved(self):
        plan = build_trade_plan(direction="long", entry1="100", entry2="90", sl="80", tp1="120", tp2="140")
        self.assertEqual(str(plan.blended_entry), "94.0")
        self.assertEqual(str(plan.rr_tp2()), "3.29")

    def test_offline_fixtures_render_prompt_without_ai(self):
        closed = {
            "D": load_fixture("htf_daily.csv"),
            "H4": load_fixture("mtf_4h.csv"),
            "H1": load_fixture("ltf_hourly.csv"),
        }
        price = closed["H1"][-1]["c"]
        now = closed["H1"][-1]["t"] + 3600
        with tempfile.TemporaryDirectory() as td, patch.dict(os.environ, {"SMC_PRESET": "swing"}):
            meta = analyze_symbol("BTCUSDT", "crypto", closed, price, now, td)
            self.assertTrue(meta["prompt"]["ready"], meta["prompt"].get("error"))
            self.assertFalse(meta["ai"]["enabled"])
            prompt = Path(td, meta["prompt"]["path"]).read_text(encoding="utf-8")
            self.assertIn("[FAKTA]", prompt)
            self.assertIn("NO VALID SETUP", prompt)
            self.assertIn("Entry 1", prompt)
            self.assertIn("Quarterly", prompt)
            for tf in ("D", "H4", "H1"):
                self.assertIsNotNone(meta["analyses"][tf])


if __name__ == "__main__":
    unittest.main()
