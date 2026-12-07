"""v26: parser Twelve Data & label sumber (offline, tanpa API)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import config  # noqa: E402
from data_source import parse_td, td_symbol  # noqa: E402


class TwelveDataTests(unittest.TestCase):
    def test_symbol_format(self):
        self.assertEqual(td_symbol("EURUSD"), "EUR/USD")
        self.assertEqual(td_symbol("gbpusd"), "GBP/USD")

    def test_parse_sorted_utc(self):
        rows, err = parse_td({"status": "ok", "values": [
            {"datetime": "2026-12-04 10:05:00", "open": "1.1", "high": "1.2", "low": "1.0", "close": "1.15"},
            {"datetime": "2026-12-04 10:00:00", "open": "1.0", "high": "1.1", "low": "0.9", "close": "1.05"}]})
        self.assertIsNone(err)
        self.assertEqual([r["t"] for r in rows], [1796378400, 1796378700])
        self.assertEqual(rows[1]["c"], 1.15)

    def test_parse_error_no_key(self):
        rows, err = parse_td({"status": "error", "code": 429, "message": "You have run out of API credits"})
        self.assertEqual(rows, [])
        self.assertIn("429", err)

    def test_labels(self):
        for s in config.TD_SYMBOLS:
            self.assertEqual(config.source_label(s), "Twelve Data")
            self.assertEqual(config.market_of(s), "forex")
        self.assertNotIn("XAUUSD", config.TD_SYMBOLS)


if __name__ == "__main__":
    unittest.main()
