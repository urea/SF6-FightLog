"""Synthetic HUD tests. No existing video or customer data is accessed."""
import sys
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import timeline
from fight_hud import Hud, hit_display, mark_combos, notice, throw_escape, drive_levels
from move_sample import features, load_samples, local_pose, register


class DriveTest(unittest.TestCase):
    def test_full_fraction_orange_and_obscured(self):
        gauges = np.zeros((2, 6, 172, 3), dtype=np.uint8)
        gauges[:, 0] = (230, 210, 120)
        gauges[:, 5] = (10, 224, 80)
        gauges[1, 5] = (179, 59, 1)
        gauges[1, 5, 130:] = (1, 125, 254)
        self.assertEqual(drive_levels(gauges), [6, 1.5])
        gauges[0, 5, 70:110] = 0
        gauges[1, 5, :32] = (10, 224, 80)
        self.assertEqual(drive_levels(gauges), [None, None])

    def test_gray_without_burnout_edge_is_not_zero(self):
        gauges = np.full((2, 6, 172, 3), 85, dtype=np.uint8)
        gauges[0, 4] = 156
        self.assertEqual(drive_levels(gauges), [0, None])
        self.assertEqual(drive_levels(np.zeros_like(gauges)), [None, None])


def screen():
    cam = np.zeros((216, 384, 3), np.uint8)
    for edge in (cam, cam[:, ::-1]):
        edge[24:26, 116:176] = (25, 195, 75)
    return cam


def damage(time, player=1, loss=5):
    return {"timeMs": time, "player": player, "loss": loss}


class HudTest(unittest.TestCase):
    def test_empty_graphic_and_short_flashes(self):
        hud = Hud()
        live = screen()
        gray = live.copy()
        gray[24:26, 208:268] = 81
        empty = gray.copy()
        empty[24:26, 208:228] = (15, 115, 240)
        frames = [live]*6 + [empty]*4 + [gray]*6 + [live]*12 + [gray]*6 + [live]*20 + [gray]*4
        for i, cam in enumerate(frames):
            hud.update(i*100, cam, [600, 600])
        markers, kinds = hud.finish([])
        self.assertIn("burnout", kinds)
        self.assertEqual(markers, [dict(timeMs=t, kind="burnout", player=2) for t in (600, 5400)])

    def test_hidden_hud_is_not_zero_occurrences(self):
        hud = Hud()
        for i in range(12):
            hud.update(i*100, screen(), [None, None])
        self.assertEqual(hud.finish([]), ([], []))
        self.assertEqual(hud.coverage, [])

    def test_coverage_needs_both_sides(self):
        hud = Hud()
        for i in range(40):
            hp = [500, 500] if i < 12 or i >= 35 else [500, None]
            hud.update(i*100, screen(), hp)
        self.assertEqual(hud.coverage, [0, 1000, 3500])

    def test_punish_and_counter_are_distinct(self):
        a, b = screen(), screen()
        a[97:103, :74] = (29, 76, 149)
        a[97:103, 13:36:3] = 242
        a[97:103, 40:72:3] = 242
        b[98:102, :41] = (35, 146, 167)
        b[98:102, 13:37:3] = 242
        self.assertEqual(notice(a), "punish")
        self.assertEqual(notice(b), "counter")
        self.assertIsNone(notice(screen()))
        h = Hud()
        for i, cam in enumerate([a, a, a, screen(), a, a, b, b, b, b]):
            h.update(i*100, cam[:, ::-1], [400, 300])
        markers, _ = h.finish([])
        self.assertEqual([(m["kind"], m["player"]) for m in markers],
                         [("punish", 2), ("counter", 2)])

    def test_one_and_two_digit_hit_counts(self):
        for player, x in ((1, 18), (1, 26), (2, 12)):
            edge = screen()
            self.assertFalse(hit_display(edge, player))
            cells = edge[85:90, x:x+11]
            cells[np.indices(cells.shape[:2]).sum(axis=0) % 2 == 0] = 255
            self.assertTrue(hit_display(edge, player))

    def test_throw_escape_uses_lower_message_not_damage_or_counter(self):
        for p in (1, 2):
            cam = screen()
            edge = cam if p == 1 else cam[:, ::-1]
            edge[131:137, :57] = (70, 14, 130) if p == 1 else (171, 56, 30)
            letters = edge[132:136, 12:52]
            for row, start in enumerate((0, 1, 0, 2)):
                letters[row, start::3] = 250
            letters[1, ::8] = 250
            letters[:, 18:21] = 10
            letters[:, [4, 16, 26, 36]] = 10
            edge[98:102, :41] = (35, 146, 167)
            edge[98:102, 13:37:3] = 242
            h = Hud()
            for i in range(16):
                h.update(i*100, cam, [400, 300])
            markers, kinds = h.finish([])
            self.assertIn("throwEscape", kinds)
            self.assertEqual([(m["kind"], m["player"]) for m in markers],
                             [("counter", p), ("throwEscape", p)])
            if p == 1:
                # DOWN has a blue-dominant purple background on the left.
                edge[131:137, :11] = (180, 32, 89)
            else:
                # REVERSAL has similar width, but a heavier lower stroke.
                letters[[1, 2]] = letters[[2, 1]]
            self.assertFalse(throw_escape(edge, p))

    def test_continuation_and_new_attack(self):
        events = [damage(t) for t in (100, 850, 3300, 3670, 5900)]
        marker = dict(timeMs=3700, player=1, kind="counter")
        mark_combos(events, [marker], {1: list(range(900, 3700, 100)), 2: []})
        self.assertEqual([e.get("joined") for e in events], [None, True, True, False, None])

    def test_cinematic_stops_at_interrupt_and_never_counts_spend_as_hit(self):
        events = [damage(200), {"timeMs": 450, "sa": 3, "player": 1, "loss": 0},
                  damage(2200), damage(5500), damage(7700, 2), damage(8400)]
        mark_combos(events, [], {1: [2250, 2350], 2: []})
        self.assertEqual([e.get("saCandidate") for e in events], [None, None, 3, 3, None, None])
        self.assertEqual([e.get("joined") for e in events], [None, None, True, True, None, None])
        missed = [{"timeMs": 500, "sa": 1, "player": 1, "loss": 0}, damage(1300, 2), damage(1600)]
        mark_combos(missed, [], {1: [], 2: []})
        self.assertFalse(any("saCandidate" in e for e in missed))

    def test_level_two_requires_visible_continuation(self):
        events = [{"timeMs": 500, "player": 2, "loss": 0, "sa": 2},
                  damage(1820, 2), damage(3210, 2), damage(4300, 2)]
        mark_combos(events, [], {1: [], 2: [3200, 3300, 3400]})
        self.assertEqual([e.get("saCandidate") for e in events], [None, 2, 2, None])

    def test_late_hit_count_during_throw(self):
        events = [damage(0), damage(2433)]
        mark_combos(events, [], {1: list(range(1200, 2900, 100)), 2: []})
        self.assertTrue(events[-1].get("joined"))

    def test_empty_package_preserves_hp_and_markers(self):
        cam = screen()
        strip = np.zeros((1920, 3), np.uint8)
        strip[193:885] = strip[1035:1727] = (10, 220, 255)
        drive = np.zeros((8, 384, 3), np.uint8)
        samples = [(strip, cam, drive)]*18
        hit = strip.copy()
        hit[193:263] = (205, 20, 30)
        samples += [(hit, cam, drive)]*20
        with patch.object(timeline, "frames", return_value=samples), \
                patch.object(timeline, "load_samples", return_value=[]), \
                patch.object(timeline, "SAMPLES", Path("nonexistent.npz")):
            out = timeline.extract(None)
        self.assertEqual(out["points"][0], [0, 100.0, 100.0])
        self.assertEqual(out["drivePoints"], [[t, None, None] for t in range(0, 1300, 100)])
        self.assertEqual(out["events"][0]["player"], 2)
        self.assertTrue(9 <= out["events"][0]["loss"] <= 11)
        self.assertIn("counter", out["markerKinds"])

    def test_meter_without_saved_digits_rejects_brief_changes(self):
        # Synthetic blue-ink distributions for 2P, with a one-frame flicker.
        one = screen()
        zero = screen()
        for img, top, middle, base in ((one, 4, 14, 12), (zero, 8, 32, 17)):
            ink = np.zeros((14, 10), bool)
            ink[:4].flat[:top] = True
            ink[-4:].flat[:base] = True
            if img is one:
                ink[4:10, 5:].flat[:middle] = True
            else:
                ink[4:10, :3] = True
                ink[4:10, 5:].flat[:middle-18] = True
            img[191:205, 348:358][ink] = (180, 20, 10)
        meter = timeline.Meter(2, [])
        readings = [meter.spend(img, 2*i+1) for i, img in
                    enumerate([one]*5 + [zero] + [one]*5 + [zero]*4)]
        self.assertFalse(any(readings[:-1]))
        self.assertEqual(readings[-1]["sa"], 1)


class PersonalSampleTest(unittest.TestCase):
    def test_custom_character_end_to_end_without_honda_file(self):
        img = screen()
        rng = np.random.default_rng(4)
        img[60:140, 100:180] = rng.integers(0, 256, (80, 80, 3), dtype=np.uint8)
        strip = np.zeros((1920, 3), np.uint8)
        strip[193:885] = strip[1035:1727] = (10, 220, 255)
        hit = strip.copy()
        hit[193:263] = (205, 20, 30)
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            register(img, "KEN", "中足", (100, 60, 80, 80), folder)
            with patch.object(timeline, "load_samples", return_value=load_samples([], folder)), \
                    patch.object(timeline, "SAMPLES", folder/"nonexistent.npz"):
                def analyze(changed):
                    drive = np.zeros((8, 384, 3), np.uint8)
                    frames = [(strip, screen(), drive)]*18 + [(changed, img, drive)]*20
                    with patch.object(timeline, "frames", return_value=frames):
                        return timeline.extract(None)["events"]
                event, = analyze(hit)
                self.assertEqual((event["fighter"], event["move"], event["player"]),
                                 ("KEN", "中足", 2))
                # A simultaneous HP drop must not award one matched sprite to both sides.
                hit[1657:1727] = (205, 20, 30)
                events = analyze(hit)
                self.assertEqual(len(events), 2)
                self.assertFalse(any("move" in e or "fighter" in e for e in events))

    def test_mirror_and_ambiguity(self):
        rng = np.random.default_rng(10)
        img = screen()
        img[60:140, 100:180] = rng.integers(0, 256, (80, 80, 3), dtype=np.uint8)
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            register(img, "KEN", "中足", (100, 60, 80, 80), folder)
            clips = [features(cv2.flip(img, 1))[16:96]]
            result = local_pose(clips, load_samples([], folder))
            self.assertEqual(result[1:], ("KEN", "中足"))
            register(img, "JP", "中P", (100, 60, 80, 80), folder)
            self.assertIsNone(local_pose(clips, load_samples([], folder)))
            self.assertIsNone(local_pose([features(screen())[16:96]], load_samples([], folder)))

    def test_invalid_reference_never_stops_analysis(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            with self.assertRaises(ValueError):
                register(screen(), "KEN", "中足", (1, 1, 10, 10), folder)
            with self.assertRaises(ValueError):
                register(screen(), "KEN", "中足", (100, 60, 80, 80), folder)
            (folder/"broken.npz").write_bytes(b"bad data")
            warnings = []
            self.assertEqual(load_samples(warnings, folder), [])
            self.assertTrue(warnings)


if __name__ == "__main__":
    unittest.main()
