"""Stream one saved 16:9 SF6 recording; output a sparse HUD timeline as JSON.

Optional pose samples come from the Honda mirror experiment and the player's
own reference crops. No network, database, model service, or retained frames.
"""
from collections import deque
import json
import os
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np

if __package__:
    from .fight_hud import Hud, drive_levels
    from .move_sample import features, load_samples, local_pose
else:
    from fight_hud import Hud, drive_levels
    from move_sample import features, load_samples, local_pose


SAMPLES = Path(__file__).resolve().parents[1] / "lib/honda-samples/features.npz"
WIDTH = 692
FPS = 30


def frames(path):
    # One pipe: pack the health strip above a thumbnail to avoid full-size
    # RGB copies or any raw frames on disk. Sample before resizing.
    parts = "".join(f"[s{i}]" for i in range(5))
    strips = "".join(f"[s{i}]crop=384:4:{i*384}:0[h{i}];" for i in range(5))
    packed = "".join(f"[h{i}]" for i in range(5))
    graph = ("fps=30:start_time=0,split=3[a][b][d];"
             "[a]crop=iw:max(2\\,ih*8/1080):0:ih*86/1080,scale=1920:8:flags=bilinear,"
             f"crop=1920:4:0:2,split=5{parts};{strips}"
             "[b]scale=384:216:flags=fast_bilinear[cam];"
             # Eight extra rows in the existing pipe, no second decode.
             # Align the source crop to even chroma rows at 720/1080/1440/2160p.
             "[d]crop=iw:max(2\\,ih*24/1080):0:ih*108/1080,scale=960:12:flags=bilinear,crop=960:8:0:2,split[dl][dr];"
             "[dl]crop=192:8:256:0[left];[dr]crop=192:8:512:0[right];"
             "[left][right]hstack[drive];"
             f"{packed}[cam][drive]vstack=inputs=7,format=bgr24")
    live = os.environ.get("FIGHTLOG_BACKGROUND") == "1"
    window = []
    if "FIGHTLOG_WINDOW" in os.environ:
        start, end = json.loads(os.environ["FIGHTLOG_WINDOW"])
        window = ["-ss", str(start / 1000), "-t", str((end-start) / 1000)]
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file",
           "-threads", "2" if live else "4", "-filter_threads", "1" if live else "2", *window, "-i", str(path), "-map", "0:v:0",
           "-an", "-sn", "-vf", graph, "-f", "rawvideo", "pipe:1"]
    flags = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0) if live else 0
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, creationflags=flags) as proc:
        try:
            while True:
                raw = proc.stdout.read(384*244*3)
                if not raw:
                    break
                img = np.frombuffer(raw, np.uint8).reshape(244, 384, 3)
                yield img[:20].reshape(5, 4, 384, 3)[:, 0].reshape(1920, 3), img[20:236], img[236:]
            if proc.wait():
                raise RuntimeError("FFmpeg could not read the timeline")
        finally:
            if proc.poll() is None:
                proc.kill()


def meter(img, player):
    x = 22 if player == 1 else 344
    b, g, r = cv2.split(img[188:208, x:x+18].astype(np.float32))
    return np.clip(b - np.maximum(g, r), 0, 145)


def read_level(local, player):
    """Conservative blue-ink counts for the standard SA digits, without samples.

    The 1P number starts four thumbnail pixels farther left in the crop
    than its 2P counterpart. Reject uncertain shapes, including the CA label.
    """
    ink = local[3:17, 4:14] > 80
    total = ink.sum()
    base = ink[-4:].sum()
    top = ink[:4].sum()
    left = ink[3:8, :5].sum()
    if player == 1:
        if 44 <= total <= 51 and 19 <= base <= 23 and 10 <= left <= 14 and top >= 9:
            return 0
        if 33 <= total <= 41 and 7 <= base <= 13 and 17 <= left <= 21 and top <= 8:
            return 1
        if 39 <= total <= 45 and 18 <= base <= 22 and 9 <= left <= 13 and 5 <= top <= 8:
            return 2
        if 47 <= total <= 53 and 15 <= base <= 18 and 15 <= left <= 18 and 8 <= top <= 12:
            return 3
    else:
        if 49 <= total <= 65 and 13 <= base <= 20 and 9 <= left <= 15 and 6 <= top <= 12:
            return 0
        if 21 <= total <= 35 and 8 <= base <= 16 and left <= 6 and 2 <= top <= 6:
            return 1
        if 38 <= total <= 46 and 19 <= base <= 24 and left <= 5 and 6 <= top <= 10:
            return 2
        if 36 <= total <= 48 and 10 <= base <= 17 and left <= 6 and 8 <= top <= 14:
            return 3
    return None


def corr(image, ref):
    return cv2.minMaxLoc(cv2.matchTemplate(image, ref, cv2.TM_CCOEFF_NORMED))[1]


def hp(strip):
    b, g, r = strip.astype(np.int16).T
    yellow = (r > 203) & (g > 149) & (g-b > 72) & (r-b > 90)
    blue = (b > 110) & (b-r > 65) & (b-g > 50) & (r < 95)
    orange = (r > 173) & (r-g > 65) & (b < 110)
    if (yellow | blue | orange).mean() < .84:
        return None
    k = np.cumsum(yellow, dtype=np.int16)
    valid = k[6:] - k[:-6] >= 5
    return WIDTH - int(valid.argmax()) if valid.any() else 0


def ms(i):
    return round(i * 1000 / FPS)


def pct(v):
    return None if v is None else round(v * 100 / WIDTH, 3)


def poses(image_set, templates):
    best = .0
    label = None
    for j, (name, pair) in enumerate(templates):
        for ref in pair:
            for img in image_set:
                score = corr(img, ref)
                threshold = .46 if name.startswith("小技") else .50
                if score > max(best, threshold):
                    best, label = score, (j, name)
    if label and label[1] == "頭突き":
        # Distinct costumes, opposite directions, separate positions.
        for img in image_set:
            for direction in (0, 1):
                a, b = (cv2.minMaxLoc(cv2.matchTemplate(img, templates[j][1][k],
                                                         cv2.TM_CCOEFF_NORMED))
                        for j, k in ((0, direction), (4, 1-direction)))
                if min(a[1], b[1]) > .5 and abs(a[3][0]-b[3][0]) > 50:
                    return -1, "頭突き"
    return label

class Meter:
    def __init__(self, player, digits):
        self.player = player
        self.digits = digits
        self.last = self.at = None
        self.history = deque(maxlen=4)

    def spend(self, cam, i):
        local = meter(cam, self.player)
        if self.digits:
            scores = [corr(local, digit) for digit in self.digits]
            level = int(np.argmax(scores))
            # Accept a weaker match only with a clear margin on the left.
            if not (scores[level] > .81 or (self.player == 1 and scores[level] > .70
                                            and scores[level]-sorted(scores)[-2] > .08)):
                level = None
        else:
            level = read_level(local, self.player)
        self.history.append(level)
        if level is None or len(self.history) < 4 or any(j != level for j in self.history):
            return None
        last, at = self.last, self.at
        self.last, self.at = level, i
        if last is not None and last > level and i - at < FPS:
            return dict(timeMs=ms(i-6), player=self.player, sa=last-level, loss=0)


class Bar:
    def __init__(self):
        self.history = deque(maxlen=4)
        self.last = self.shown = None
        self.at = -1000

    def update(self, value, i):
        self.history.append(value)
        if i-self.at > 15:
            self.shown = None
        if len(self.history) < 4 or None in self.history:
            return None
        value = self.history[0]
        if max(abs(v-value) for v in self.history) > 2:
            return None
        loss = None
        if self.last is None or i-self.at > 180 or value > self.last+4:
            self.last = WIDTH if value > 685 else value
        elif value < self.last-4:
            loss = self.last - value
            self.last = value
        self.shown = self.last
        self.at = i
        return pct(loss)


def extract(path):
    templates, digits, warnings = [], [], []
    personal = load_samples(warnings)
    if SAMPLES.exists():
        with np.load(SAMPLES, allow_pickle=False) as data:
            for j, name in enumerate(["頭突き", "OD頭突き", "小技①", "小技②", "頭突き"]):
                ref = data[f"p{j}"]
                templates.append((name, (ref, cv2.flip(ref, 1))))
            digits = [data[f"d{j}"] for j in range(4)]
    meters = [Meter(p, digits) for p in (1, 2)]
    points, events, drive_points = [], [], []
    bars = [Bar(), Bar()]
    hud = Hud()
    history = deque(maxlen=14)
    waiting = deque()
    previous = (None, None)
    for i, (strip, cam, drive) in enumerate(frames(path)):
        if i % 2:
            if templates or personal:
                history.append((i, features(cam)[16:96]))
            for m in meters:
                spent = m.spend(cam, i)
                if spent:
                    events.append(spent)
        raw = [hp(strip[193:885]), hp(strip[1035:1727][::-1])]
        if raw == [0, 0]:
            raw = [None, None]
        if i % 3 == 0:
            hud.update(ms(i), cam, raw)
            levels = drive_levels(np.stack((drive[:6, 16:188], drive[:6, 367:195:-1])))
            drive_points.append([ms(i), *levels])
        for side, bar in enumerate(bars):
            loss = bar.update(raw[side], i)
            if loss:
                event = dict(timeMs=ms(i-3), player=2-side, loss=loss)
                events.append(event)
                waiting.append((i-3, event))
        shown = tuple(b.shown for b in bars)
        if shown != previous:
            points.append([ms(max(i-3, 0)), *map(pct, shown)])
            previous = shown
        while waiting and waiting[0][0]+10 <= i:
            at, event = waiting.popleft()
            first = round(at/2)*2 - 1
            images = [img for k, img in history if first <= k <= first+10]
            match = local_pose(images, personal) if images and personal else None
            if match:
                index, event["fighter"], event["move"] = match
                event["sample"] = len(templates)+index
            else:
                label = poses(images, templates)
                if label:
                    event["sample"], event["move"] = label
    events.sort(key=lambda e: e["timeMs"])
    last_sa = {}
    previous = {}
    seen = {}
    pairs = set()
    for event in events:
        player = event["player"]
        at = event["timeMs"]
        if event.get("sa"):
            last_sa[player] = at
            continue
        sample = event.pop("sample", None)
        if at - last_sa.get(player, -10000) < 2500:
            event.pop("move", None)
        # Both bars sometimes decrease when only one player is attacking
        # (armour). Never credit the same matched sprite to both players.
        if sample is not None and sample >= 0:
            other = seen.get((3-player, sample))
            if other and at - other["timeMs"] <= 100:
                event.pop("move", None)
                other.pop("move", None)
            seen[player, sample] = event
        # Only keep a light string if both example poses appeared in order.
        prev = previous.get(player)
        if (event.get("move") == "小技②" and prev and prev.get("move") == "小技①"
                and 120 <= at - prev["timeMs"] <= 500):
            pairs.update((id(prev), id(event)))
        previous[player] = event
    for event in events:
        if not event.get("fighter") and event.get("move", "").startswith("小技") and id(event) not in pairs:
            event.pop("move")
        if "move" not in event:
            event.pop("fighter", None)
    markers, kinds = hud.finish(events)
    return dict(points=points, drivePoints=drive_points, events=events, warnings=warnings,
                markers=markers, markerKinds=kinds, markerCoverage=hud.coverage)


if __name__ == "__main__":
    cv2.setNumThreads(1)
    print(json.dumps(extract(Path(sys.argv[1]).resolve()), separators=(",", ":")))
