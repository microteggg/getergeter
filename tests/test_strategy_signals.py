import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, os.path.join(ROOT, "engine"))

from strategy_signals import (StrategyJournal, build_bbma, build_bos,
                              fixed_outcome, strategy_stats)


def bar(t, o, h, l, c):
    return {"t": t, "o": o, "h": h, "l": l, "c": c}


class UnifiedStrategyTests(unittest.TestCase):
    def test_eurusd_bos_requires_closed_displacement_and_prior_h4_alignment(self):
        h1 = [bar(i * 3600, 100 + i, 102 + i, 99 + i, 101 + i) for i in range(5)]
        h4 = [bar(i * 14400, 95 + i, 105 + i, 90 + i, 101 + i) for i in range(2)]
        event = {"id": "e1", "type": "BOS", "scope": "internal", "dir": "bull",
                 "index": 4, "t": h1[4]["t"], "displacement": True}
        h4_event = {"id": "h4", "type": "BOS", "scope": "swing", "dir": "bull",
                    "index": 0, "t": h4[0]["t"], "displacement": True}
        tfs = {
            "H1": {"_smc": {"events": [event], "swing_len": 2, "s_lows": [], "s_highs": []}, "_atr14": [1] * 5},
            "H4": {"_smc": {"events": [h4_event]}},
        }
        got = build_bos("EURUSD", tfs, {"H1": h1, "H4": h4}, 5)
        self.assertEqual(len(got["signals"]), 1)
        self.assertEqual(got["signals"][0]["signal"], "BUY")
        self.assertEqual(got["signals"][0]["close_t"], h1[4]["t"] + 3600)
        self.assertTrue(got["signals"][0]["h4_aligned"])

        tfs["H1"]["_smc"]["events"][0]["displacement"] = False
        self.assertEqual(build_bos("EURUSD", tfs, {"H1": h1, "H4": h4}, 5)["signals"], [])

    def test_bbma_is_indicator_layer_with_aligned_series(self):
        bars = []
        for i in range(90):
            price = 100 + i * 0.15
            bars.append(bar(i * 900, price - 0.1, price + 0.4, price - 0.5, price + 0.2))
        got = build_bbma("XAUUSD", "M15", bars, 2)
        self.assertEqual(len(got["lines"]["ema50"]), len(bars))
        self.assertEqual(len(got["lines"]["bb_mid"]), len(bars))
        self.assertIn(got["summary"]["signal"], ("BUY", "SELL", "WAIT"))

    def test_same_bar_collision_is_loss(self):
        signal = {"dir": "bull", "sl": 90, "tp2": 120, "rr": 2}
        out = fixed_outcome(signal, [bar(1, 100, 125, 85, 110)])
        self.assertEqual(out["status"], "LOSS")
        self.assertTrue(out["ambig"])
        self.assertEqual(out["result_r"], -1.0)

    def test_journal_separates_historical_and_paper_and_computes_metrics(self):
        now = 10_000
        old = {"id": "old", "strategy": "BBMA_M15", "family": "BBMA", "symbol": "EURUSD", "tf": "M15",
               "dir": "bull", "signal": "BUY", "close_t": 1_000, "t": 100, "entry": 100, "sl": 90,
               "tp1": 110, "tp2": 120, "rr": 2}
        live = dict(old, id="live", close_t=9_500, t=8_600)
        with tempfile.TemporaryDirectory() as td:
            journal = StrategyJournal(td, "EURUSD")
            journal.merge([old, live], now)
            self.assertEqual(journal.signals["old"]["source"], "historical")
            self.assertEqual(journal.signals["live"]["source"], "paper")
            journal.signals["old"].update(status="WIN", result_r=2.0, exit_t=2_000)
            journal.signals["live"].update(status="LOSS", result_r=-1.0, exit_t=9_900)
            metrics = strategy_stats(list(journal.signals.values()))
            self.assertEqual(metrics["net_r"], 1.0)
            self.assertEqual(metrics["max_losing_streak"], 1)


if __name__ == "__main__":
    unittest.main()
