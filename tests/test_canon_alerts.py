import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, os.path.join(ROOT, "engine"))

import canon_alerts  # noqa: E402

CFG = {"enabled": True, "tfs": ["H1"], "poi_tfs": ["H1"], "types": list(canon_alerts.ALL_TYPES),
       "symbols": [], "max_msg": 12}


def pair(price=100.0, cls="Ranging/Mixed", mss=None, rb=None, fvgs=None, ts=None):
    return {"digits": 2, "price": price, "tf": {"H1": {"smc": {
        "structure_class": cls, "mss": mss, "cisd": None, "turtle_soup": ts,
        "range_box": rb or {"high": 110.0, "low": 90.0, "high_status": "untested", "low_status": "untested"},
        "fvgs": fvgs or [], "order_blocks": []}}}}


class CanonAlertTests(unittest.TestCase):
    def test_first_run_only_seeds(self):
        p = pair(mss={"direction": "BULLISH", "level": 99.0, "age": 0},
                 fvgs=[{"id": "f1", "dir": "bull", "bottom": 99, "top": 101, "filled": False, "inverted": False}])
        lines, mem = canon_alerts.scan_pair("X", p, {}, CFG)
        self.assertEqual(lines, [])
        self.assertIn("H1|f1", mem["poi"])
        lines, _ = canon_alerts.scan_pair("X", p, mem, CFG)     # kondisi sama -> tetap diam
        self.assertEqual(lines, [])

    def test_new_events_fire_once(self):
        _, mem = canon_alerts.scan_pair("X", pair(), {}, CFG)
        p2 = pair(price=100.5, cls="Bullish/Up",
                  mss={"direction": "BULLISH", "level": 99.5, "age": 0, "with_fvg": True},
                  rb={"high": 110.0, "low": 90.0, "high_status": "untested", "low_status": "wick_sweep",
                      "low_sweep_age": 1},
                  fvgs=[{"id": "f2", "dir": "bull", "bottom": 100, "top": 101, "filled": False, "inverted": False}],
                  ts="Bullish Turtle Soup")
        lines, mem2 = canon_alerts.scan_pair("X", p2, mem, CFG)
        text = "\n".join(lines)
        for word in ("struktur berubah", "MSS Bullish", "+FVG", "wick sweep", "Turtle Soup", "harga masuk Bull FVG"):
            self.assertIn(word, text)
        again, _ = canon_alerts.scan_pair("X", p2, mem2, CFG)
        self.assertEqual(again, [])

    def test_stale_signal_and_disabled_type_are_skipped(self):
        _, mem = canon_alerts.scan_pair("X", pair(), {}, CFG)
        cfg = dict(CFG, types=["STRUCTURE"])
        lines, _ = canon_alerts.scan_pair("X", pair(mss={"direction": "BEARISH", "level": 1, "age": 5}), mem, cfg)
        self.assertEqual(lines, [])

    def test_run_respects_max_and_errors(self):
        class E:
            def __init__(self):
                self.p, self.errors, self.now, self.log = {}, {"B": "gagal"}, 1, []

            def _tg_log(self, q, status, err, ids):
                self.log.append(status)
        e = E()
        os.environ["CANON_ALERT_TFS"] = "H1"
        os.environ["CANON_ALERT_MAX_MSG"] = "1"
        try:
            pairs = {"A": pair(), "B": pair(), "C": pair()}
            canon_alerts.run(e, pairs, lambda t: (True, None))
            self.assertNotIn("B", e.p["canon_alerts"])
            hot = {k: pair(cls="Bearish/Down") for k in pairs}
            sent = []
            out = canon_alerts.run(e, hot, lambda t: (sent.append(t) or True, None))
            self.assertEqual(len(sent), 1)
            self.assertEqual(out["dropped"], 1)
        finally:
            os.environ.pop("CANON_ALERT_TFS", None)
            os.environ.pop("CANON_ALERT_MAX_MSG", None)


if __name__ == "__main__":
    unittest.main()
