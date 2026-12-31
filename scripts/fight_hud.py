"""Local SF6 HUD observations on the 384 x 216 timeline thumbnail.

Player numbers always refer to the HUD. Player 1 stays on its left even
after a cross-up. No OCR service or extra video decode is needed.
"""
from bisect import bisect_left, bisect_right

import numpy as np


# Interior of the six cells, from the timer outwards, in a 960x540 HUD.
# The narrow BGR crops start at x=272 (or the mirrored coordinate), y=56.
_CELLS = np.rint(439 - np.arange(6)*27.6).astype(int)[:, None] - 272 - np.arange(20)


def drive_levels(crops):
    """Return the usable drive on each side. Hidden gauges are not burnout."""
    # Gather only the rim, upper edge and fill rows. Widen before subtracting.
    rim, upper, fill = crops[:, [0, 4, 5]][:, :, _CELLS].astype(np.int16).transpose(1, 0, 2, 3, 4)
    b, g, r = np.moveaxis(fill, -1, 0)
    lit = ((g > 138) & (g-b > 38) & (g-r > 12)) | ((r > 164) & (g > 85) & (r-g > 25) & (g-b > 33))
    spent = (~lit) & (b > 80) & (b-g > 6) & (b-r > 24) & (g < 115) & (r < 100)
    gray = (np.ptp(fill, axis=-1) < 26) & (g > 55)
    burnout = (gray.sum((1, 2)) > 98) & ((gray & (upper[..., 1]-g > 20)).sum((1, 2)) > 36)
    border = ((rim[..., 0] > 176) & (rim[..., 1] > 120)).sum((1, 2))
    full, used = lit.sum(axis=2), spent.sum(axis=2)
    result = []
    for side in (0, 1):
        if burnout[side]:
            result.append(0)
            continue
        cells = full[side] + used[side]
        total = int(cells.sum())
        # A partial cell can contain both colors. A lit cell *after* a
        # depleted one, or an obscured cell, is not a reliable reading.
        invalid = np.any((full[side, 1:] > 2) & (used[side, :-1] > 2))
        if border[side] < 70 or total < 106 or cells.min() < 14 or invalid:
            result.append(None)
        else:
            result.append(round(6 * int(full[side].sum()) / total, 1))
    return result


def drive_state(strip):
    """A spent gauge is still saturated. Only burnout turns the strip gray."""
    sat = np.ptp(strip, axis=2)
    level = strip[:, :, 1]
    gray = (sat < 25) & (((level > 62) & (level < 105)) | ((level > 128) & (level < 170)))
    if gray.mean() > .83:
        return "gray"
    if np.mean(sat > 60) > .65:
        return "live"
    # The orange EMPTY graphic covers part of the bar at the transition.
    if np.mean(sat < 25) > .4:
        return "changing"
    return None


def notice(edge):
    """Read only the newest row. Older messages slide down under this one."""
    white = edge[97:103, :74].min(axis=2) > 175
    if white[:, 12:37].sum() < 13 or white[:, :11].sum() > 10:
        return None
    b, g, r = edge[98:102, 1:10].mean(axis=(0, 1))
    text = white[:, 12:72]
    # PUNISH COUNTER is taller, orange and extends to x=71. COUNTER is
    # yellow and ends at x=36. Do not also count the second word of PUNISH.
    # Both words end at the same baseline. Bright stage signs and hit
    # sparks extend vertically past that baseline, even on an orange stage.
    if (r-g > 15 and r-b > 25 and 90 <= text.sum() <= 177
            and text[:, 26:37].sum() >= 8 and text[:, 41:].sum() >= 23
            and text[0].sum() >= 16 and text[-1].sum() >= 16
            and text.sum(axis=1).min() >= 8
            and (edge[[96, 103], 12:72].min(axis=2) > 175).sum() <= 12):
        return "punish"
    short = text[1:5, :25]
    if (g-b > 22 and r-b > 35 and 13 <= short.sum() <= 56
            and short.sum(axis=1).min() >= 1 and short[:, 17:].sum() >= 4
            and text[:, 26:34].sum() <= 3 and text[[0, 5], :25].sum() < 9):
        return "counter"
    return None


def throw_escape(edge, player):
    """THROW ESCAPE occupies the lower notice row, even during a counter."""
    ink = edge[131:137, :57].min(axis=2) > 170
    text = ink[1:5, 12:52]
    if not (40 <= text.sum() <= 81 and ink[[0, 5], 12:52].sum() <= 6
            and ink[:, :11].sum() <= 4 and ink[:, 53:].sum() <= 4):
        return False
    b, g, r = edge[131:137, 2:10].mean(axis=(0, 1))
    if player == 1:
        # DOWN is also purple, but has a blue-dominant background.
        if r-g < 55 or b-g < 14 or r-b < 15:
            return False
    elif b-g < 55 or b-r < 55:
        return False
    # Two words nearly equal in width, with a gap near the middle. Other
    # notifications share the same pink/blue background but not this shape.
    bands = text.reshape(4, 5, 8).sum(axis=(0, 2))
    # REVERSAL has more ink in the lower half of the lettering.
    return bool(19 <= text.any(axis=0).sum() <= 34 and text.sum(axis=1).min() >= 6
                and text[1].sum() >= 14 and text[1].sum() > text[2].sum()
                and bands.min() >= 4 and bands.max() <= 21
                and bands[-1] >= 9 and text[:, 18:21].sum() <= 5
                and (bands[3] <= 13 if player == 1 else bands[3] >= 11))


def hit_display(edge, player):
    # The small HITS word is on the right of the digit on both sides.
    # 'edge' is measured from the outside toward the middle of the screen.
    # On 1P a second digit pushes HITS eight pixels farther to the right.
    for x in ((18, 26) if player == 1 else (12,)):
        ink = edge[85:90, x:x+11].min(axis=2) > 190
        if (19 <= ink.sum() <= 43 and ink.sum(axis=1).min() >= 2
                and ink.any(axis=0).sum() >= 7):
            return True
    return False


class Side:
    def __init__(self, player):
        self.player = player
        self.hits = []
        self.live = self.gray = self.usable = 0
        self.changing = self.pending = self.shown = None
        self.burnt = False
        self.count = 0
        self.last_seen = -1000
        self.last_drive = -1000
        self.initial = 0
        self.escape = 0
        self.last_escape = -3000

    def drive(self, time, state):
        if time-self.last_drive > 150:
            self.live = self.gray = 0
            self.changing = None
        self.last_drive = time
        self.live = self.live+1 if state == "live" else 0
        self.gray = self.gray+1 if state == "gray" else 0
        if state in ("live", "gray"):
            self.usable += 1
        # A super animation can tint the same burned-out gauge for a second.
        # Re-arm only after the normal drive colors have actually returned.
        if self.live >= 20:
            self.burnt = False
        if state == "live":
            self.changing = None
        if state in ("changing", "gray") and self.changing is None:
            self.changing = time
        if self.gray == 3 and not self.burnt:
            self.burnt = True
            # Debounce the reading, but return the beginning of the transition.
            at = self.changing if time-self.changing <= 1100 else time-200
            return dict(kind="burnout", player=self.player, timeMs=at)

    def message(self, time, kind):
        if time-self.last_seen > 300:
            self.shown = None
        if not kind or kind != self.pending:
            self.pending = kind
            self.initial = time
            self.count = 0
        if kind:
            self.last_seen = time
            self.count += 1
            if self.count == 2 and self.shown != kind:
                self.shown = kind
                return dict(kind=kind, player=self.player, timeMs=self.initial)


class Hud:
    def __init__(self):
        self.sides = {p: Side(p) for p in (1, 2)}
        self.markers = []
        self.coverage = []
        self.visible = -1000

    def update(self, time, cam, hp):
        """Sample every 100 ms. Skip menus and tolerate brief HUD flashes."""
        if any(v is not None for v in hp):
            self.visible = time
        both = all(v is not None for v in hp)
        for player, side in self.sides.items():
            # Drive is on the inside. Read the notifications from the outside.
            edge = cam if player == 1 else cam[:, ::-1]
            # A cinematic may hide both gauges. These observations are used
            # only to bridge *actual* HP drops, never to create events.
            if hit_display(edge, player):
                side.hits.append(time)
            if time-self.visible > 300:
                continue
            state = drive_state(edge[24:26, 116:176])
            both = both and state in ("live", "gray")
            marker = side.drive(time, state)
            if marker:
                self.markers.append(marker)
            marker = side.message(time, notice(edge))
            if marker:
                self.markers.append(marker)
            # Keep the two message tracks independent of one another.
            side.escape = side.escape+1 if throw_escape(edge, player) else 0
            if side.escape == 3 and time-side.last_escape > 1800:
                side.last_escape = time
                self.markers.append(dict(kind="throwEscape", player=player, timeMs=time-200))
        if both and (not self.coverage or time-self.coverage[-1] >= 1000):
            self.coverage.append(time)

    def finish(self, events):
        markers = []
        seen = {}
        times = {p: [e["timeMs"] for e in events if e["player"] == p and e.get("loss")]
                 for p in (1, 2)}
        for marker in sorted(self.markers, key=lambda m: m["timeMs"]):
            p, t, kind = marker["player"], marker["timeMs"], marker["kind"]
            # A KO flash can briefly obscure a message, then reveal the
            # same one. Keep two close notices if another hit supports them.
            if (kind in ("counter", "punish") and t-seen.get((p, kind), -3000) < 2050
                    and bisect_left(times[p], t-240) == bisect_right(times[p], t+220)):
                continue
            seen[p, kind] = t
            markers.append(marker)
        kinds = []
        if self.coverage and min(s.usable for s in self.sides.values()) >= 5:
            kinds = ["burnout", "punish", "counter", "throwEscape"]
        hit_times = {p: side.hits for p, side in self.sides.items()}
        mark_combos(events, markers, hit_times)
        return markers, kinds


def mark_combos(events, markers, hit_times):
    """Add only evidence that improves on the old 700 ms grouping fallback.

    Do not change the order, timestamps or amount of HP lost. Manually
    reviewed intervals are applied by the JS reader after this step.
    """
    starts = {p: [m["timeMs"] for m in markers if m["player"] == p
                  and m["kind"] in ("punish", "counter")] for p in (1, 2)}
    prev = None
    spend = None
    super_start = None
    level = None
    for hit in events:
        p, t = hit["player"], hit["timeMs"]
        if hit.get("sa"):
            spend = hit
            super_start = None
            continue
        if not hit.get("loss"):
            continue
        elapsed = t-spend["timeMs"] if spend and spend["player"] == p else 0
        if 760 <= elapsed <= 1700 or (spend and spend.get("sa") == 3 and 1700 < elapsed <= 2600):
            hit["saCandidate"] = spend["sa"]
        if prev and prev["player"] == p:
            a = prev["timeMs"]
            messages = starts[p]
            fresh = bisect_right(messages, t+130) > bisect_left(messages, max(a+150, t-300))
            if fresh:
                hit["joined"] = False
                super_start = None
            elif t-a > 700:
                hits = hit_times[p]
                near = bisect_right(hits, t+400)-bisect_left(hits, t-50) >= 2
                middle = hits[bisect_left(hits, a):bisect_right(hits, t)]
                # A throw can delay the appearance of the hit count until
                # well after the first drop. Require it to persist up to the
                # next drop instead of widening the gap for every attack.
                sustained = (len(middle)*200 >= t-a and middle[0]-a <= 1300
                             and t-middle[-1] <= 850
                             and all(y-x <= 850 for x, y in zip(middle, middle[1:])))
                # A persistent HITS label bridges long attacks and super
                # cinematics. A previous combo's fading digits do not.
                if (near and (t-a <= 1500 or (t-a <= 4500 and sustained)
                              or (hit.get("saCandidate") and 0 <= spend["timeMs"]-a < 550))):
                    hit["joined"] = True
                elif t-a <= 1000 and sustained and t-middle[-1] <= 250:
                    hit["joined"] = True
            # A level-three cinematic can deal several widely spaced HP
            # drops before a hit count appears. Stop at a new attack, the
            # opponent's hit, the time limit, or a large closing drop.
            if level == 3 and super_start is not None and t-super_start <= 8200 and t-a <= 4000:
                hit["saCandidate"] = 3
                hit["joined"] = True
                if hit["loss"] >= 9:
                    super_start = None
            elif (level == 2 and super_start is not None and t-super_start <= 3300
                  and t-a >= 700 and hit.get("joined")):
                hit["saCandidate"] = 2
            else:
                super_start = None
        else:
            super_start = None
        if spend and hit.get("saCandidate") in (2, 3):
            level = hit["saCandidate"]
            super_start = t
        if hit.get("saCandidate"):
            hit.pop("move", None)
            hit.pop("fighter", None)
        prev = hit
        spend = None
