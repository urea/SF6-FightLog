"""Opt-in local pose samples. Never opens or changes a recording or a timeline."""
import argparse
from pathlib import Path
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

import cv2
import numpy as np


SAMPLE_DIR = Path(__file__).resolve().parents[1] / "work/move-samples"
LIMIT = 24


def features(img):
    small = cv2.resize(img, (192, 108), interpolation=cv2.INTER_AREA).astype(np.float32)
    b, g, r = cv2.split(small)
    y = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    return cv2.merge([y, (b-g)*.7, (r-g)*.7])


def validate(fighter, move, crop):
    for text in (fighter, move):
        if not (1 <= len(text) <= 40 and text.isprintable() and text == text.strip()):
            raise ValueError("キャラ名・技名は各40文字以内で指定してください。")
    if (crop.ndim != 3 or crop.shape[2] != 3 or crop.dtype != np.float32
            or not 12 <= crop.shape[0] <= 74 or not 12 <= crop.shape[1] <= 96
            or not np.isfinite(crop).all() or np.std(crop[:, :, 0]) < 12):
        raise ValueError("技の形が分かる大きさで、攻撃側だけを囲んでください。")


def register(img, fighter, move, box, folder=SAMPLE_DIR):
    h, w = img.shape[:2]
    if abs(w/h-16/9) > .02:
        raise ValueError("余白のない16:9の画面を使用してください。")
    x, y, width, height = box
    x1, x2 = (round(v*192/w) for v in (x, x+width))
    y1, y2 = (round(v*108/h) for v in (y, y+height))
    if not (0 <= x1 < x2 <= 192 and 16 <= y1 < y2 <= 96):
        raise ValueError("画面の上下のゲージを除く範囲を指定してください。")
    fighter = fighter.replace("_", "")
    crop = features(cv2.resize(img, (384, 216), interpolation=cv2.INTER_AREA))[y1:y2, x1:x2]
    validate(fighter, move, crop)
    folder.mkdir(exist_ok=True, parents=True)
    if len(list(folder.glob("*.npz"))) >= LIMIT:
        raise ValueError(f"個人見本は{LIMIT}件までです。使わない見本を別の場所へ移してください。")
    dest = folder / (uuid4().hex + ".npz")
    with dest.open("xb") as f:
        np.savez_compressed(f, fighter=fighter, move=move, crop=crop)
    return dest


def load_samples(warnings, folder=SAMPLE_DIR):
    samples = []
    for path in sorted(folder.glob("*.npz")):
        if len(samples) >= LIMIT:
            warnings.append(f"個人見本は{LIMIT}件まで使用します。")
            break
        try:
            if path.is_symlink() or path.stat().st_size > 100_000:
                raise ValueError
            with ZipFile(path) as z:
                if sum(info.file_size for info in z.infolist()) > 100_000:
                    raise ValueError
            with np.load(path, allow_pickle=False) as data:
                fighter, move, crop = str(data["fighter"]), str(data["move"]), data["crop"]
            validate(fighter, move, crop)
            samples.append((fighter, move, (crop, cv2.flip(crop, 1))))
        except (BadZipFile, OSError, EOFError, KeyError, TypeError, ValueError):
            warnings.append("読み取れない個人見本を除外しました。")
    return samples


def local_pose(images, samples):
    # Competing labels with similar scores are ambiguous, even across fighters.
    scores = {}
    for index, (fighter, move, pair) in enumerate(samples):
        best = max(cv2.minMaxLoc(cv2.matchTemplate(img, ref, cv2.TM_CCOEFF_NORMED))[1]
                   for img in images for ref in pair)
        key = (fighter, move)
        if best > scores.get(key, (0,))[0]:
            scores[key] = best, index
    if not scores:
        return None
    key = max(scores, key=scores.get)
    best, index = scores.pop(key)
    if best >= .74 and all(best-other >= .06 for other, _ in scores.values()):
        return index, *key


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="手元の16:9の静止画から技の見本を登録します。")
    parser.add_argument("image", type=Path)
    parser.add_argument("--fighter", required=True)
    parser.add_argument("--move", required=True)
    parser.add_argument("--box", type=int, nargs=4, required=True, metavar=("X", "Y", "W", "H"))
    args = parser.parse_args()
    try:
        img = cv2.imdecode(np.fromfile(args.image, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("画像を読み取れませんでした。")
        print(register(img, args.fighter, args.move, args.box))
    except (OSError, ValueError, cv2.error) as exc:
        parser.error(str(exc))
