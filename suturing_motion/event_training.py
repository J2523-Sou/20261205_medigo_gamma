#!/usr/bin/env python3
"""Consent-gated, offline temporal event detector for suturing events.

This is separate from pipeline.py's optical-flow model. It never reads users.json
and never opens a video unless its record has explicit training consent and both
the annotator and an independent reviewer marked the full clip as reviewed.
"""

import argparse
import bisect
import hashlib
import hmac
import json
import os
import random
import re
import subprocess
import sys
import uuid
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset

ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT.parent
EVENT_CODES = ("1", "2", "3", "4", "5", "R", "E")
EVENT_INDEX = {code: index for index, code in enumerate(EVENT_CODES)}
CANONICAL_EVENT_NAMES = {
    "1": "① 準備", "2": "② 運針", "3": "③ 引き抜き", "4": "④ 結紮", "5": "1針終了",
    "R": "持ち直し", "E": "刺し直し",
}
SAMPLE_HZ = 5
POSITIVE_TOLERANCE_S = 0.1
UNCERTAIN_MARGIN_S = 0.25
GATES = {
    "train": {"positive_events": 20, "users": 3, "negative_minutes": 10, "negative_users": 3, "negative_videos": 6},
    "val": {"positive_events": 5, "users": 1, "negative_minutes": 2, "negative_users": 1, "negative_videos": 2},
    "test": {"positive_events": 10, "users": 2, "negative_minutes": 10, "negative_users": 2, "negative_videos": 4},
}


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def read_key():
    value = os.environ.get("MEDIGO_PSEUDONYM_SECRET", "")
    key = value.encode("utf-8")
    if len(key) < 32:
        raise RuntimeError("MEDIGO_PSEUDONYM_SECRET に32文字以上の秘密値を環境変数で設定してください。")
    return key


def pseudonym(key, namespace, value):
    digest = hmac.new(key, f"{namespace}:{value}".encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{namespace[:1]}-{digest[:24]}"


def safe_write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_text(content, encoding="utf-8")
        os.chmod(temporary, 0o600)
        temporary.replace(path)
        os.chmod(path, 0o600)
    finally:
        temporary.unlink(missing_ok=True)


def load_record(record_dir):
    flags_path = record_dir / "flags.json"
    try:
        document = json.loads(flags_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None, "invalid_json"

    consent = document.get("training_consent") or {}
    if consent.get("opted_in") is not True or not consent.get("consented_at") or not consent.get("consent_version"):
        return None, "no_explicit_consent"

    configured_names = document.get("event_name_definitions") or {}
    if not isinstance(configured_names, dict):
        return None, "invalid_event_definitions"
    if (configured_names and any(code not in configured_names for code in ("1", "2", "3", "4", "5"))) or any(
        str(configured_names.get(code, name)) != name for code, name in CANONICAL_EVENT_NAMES.items()
    ):
        return None, "noncanonical_event_definitions"

    owner_id = document.get("user_id")
    annotation = document.get("annotation_review") or {}
    if not isinstance(owner_id, str) or not owner_id or annotation.get("status") != "complete" or annotation.get("reviewer_user_id") != owner_id:
        return None, "annotator_review_missing"
    if (not annotation.get("reviewed_at") or annotation.get("scope_start_s") != 0 or
        not isinstance(annotation.get("scope_end_s"), (int, float)) or
        not np.isfinite(annotation.get("scope_end_s"))):
        return None, "annotator_review_scope_missing"

    independent = document.get("independent_event_review") or {}
    if (independent.get("verified_positive_events") is not True or
        not independent.get("reviewer_user_id") or independent.get("reviewer_user_id") == owner_id or
        not independent.get("reviewed_at") or independent.get("scope_start_s") != 0 or
        not isinstance(independent.get("scope_end_s"), (int, float)) or not np.isfinite(independent.get("scope_end_s"))):
        return None, "independent_review_missing"

    video_path = record_dir / "video.mp4"
    if not video_path.is_file():
        return None, "video_missing"
    duration = float(document.get("video", {}).get("duration_s") or 0)
    if not np.isfinite(duration) or duration <= 0:
        return None, "invalid_duration"
    if abs(float(annotation["scope_end_s"]) - duration) > 0.02 or abs(float(independent["scope_end_s"]) - duration) > 0.02:
        return None, "review_scope_mismatch"

    absent = set(map(str, independent.get("verified_absent_events") or []))
    if absent - set(EVENT_CODES):
        return None, "invalid_review_events"
    events = []
    for entry in document.get("events") or []:
        code = str(entry.get("event", ""))
        if code not in EVENT_INDEX:
            continue
        time_s = entry.get("time_s")
        if not isinstance(time_s, (int, float)) or not np.isfinite(time_s) or time_s < 0 or time_s > duration:
            return None, "invalid_event_time"
        if code in absent:
            return None, "conflicting_review"
        events.append({"event": code, "time_s": float(time_s)})

    positive_codes = {event["event"] for event in events}
    if absent & positive_codes:
        return None, "conflicting_review"

    return {
        "record_id": record_dir.name,
        "owner_id": owner_id,
        "video_path": video_path,
        "document": document,
        "duration_s": duration,
        "events": events,
        "absent_codes": absent,
        "independent_event_review": independent,
        "consent_version": consent["consent_version"],
    }, "eligible"


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def dhash(frame):
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    bits = small[:, 1:] > small[:, :-1]
    value = 0
    for bit in bits.flatten():
        value = (value << 1) | int(bit)
    return value


def fingerprint_video(path):
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise ValueError("動画を読み込めません")
    fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    if not 1 <= fps <= 240 or frame_count < 1:
        cap.release()
        raise ValueError("動画のFPSまたはフレーム数が不正です")
    duration = frame_count / fps
    signatures = []
    for fraction in (0.1, 0.5, 0.9):
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0, duration * fraction * 1000))
        ok, frame = cap.read()
        if ok:
            signatures.append(dhash(frame))
    cap.release()
    if len(signatures) < 2:
        raise ValueError("動画 fingerprint を作れません")
    return fps, frame_count, duration, signatures


def hamming(left, right):
    return (left ^ right).bit_count()


class UnionFind:
    def __init__(self, values):
        self.parent = {value: value for value in values}

    def find(self, value):
        if self.parent[value] != value:
            self.parent[value] = self.find(self.parent[value])
        return self.parent[value]

    def union(self, left, right):
        left_root, right_root = self.find(left), self.find(right)
        if left_root != right_root:
            self.parent[max(left_root, right_root)] = min(left_root, right_root)


def scan_records(records_dir, key):
    if not records_dir.is_dir():
        raise FileNotFoundError(f"records directory not found: {records_dir}")
    accepted = []
    skipped = Counter()
    for record_dir in sorted(records_dir.iterdir()):
        if not record_dir.is_dir():
            continue
        candidate, reason = load_record(record_dir)
        if candidate is None:
            skipped[reason] += 1
            continue
        try:
            candidate["fps"], candidate["frame_count"], actual_duration, candidate["fingerprints"] = fingerprint_video(candidate["video_path"])
            if abs(actual_duration - candidate["duration_s"]) > 0.5:
                skipped["duration_mismatch"] += 1
                continue
            candidate["duration_s"] = min(candidate["duration_s"], actual_duration)
            candidate["raw_video_sha"] = sha256_file(candidate["video_path"])
            candidate["user_pid"] = pseudonym(key, "user", candidate["owner_id"])
            candidate["record_pid"] = pseudonym(key, "record", candidate["record_id"])
            candidate["video_pid"] = pseudonym(key, "video", candidate["raw_video_sha"])
            candidate["reviewed_positive_events"] = bool(candidate["independent_event_review"].get("verified_positive_events"))
            accepted.append(candidate)
        except (ValueError, OSError, cv2.error):
            skipped["unreadable_video"] += 1
    return accepted, skipped


def assign_splits(records, seed):
    users = sorted({record["owner_id"] for record in records})
    uf = UnionFind(users)
    for index, left in enumerate(records):
        for right in records[index + 1:]:
            exact_duplicate = left["raw_video_sha"] == right["raw_video_sha"]
            near_duplicate = sum(hamming(a, b) <= 5 for a, b in zip(left["fingerprints"], right["fingerprints"])) >= 2
            if exact_duplicate or near_duplicate:
                uf.union(left["owner_id"], right["owner_id"])
    groups = sorted({uf.find(user) for user in users})
    rng = random.Random(seed)
    rng.shuffle(groups)
    if len(groups) >= 6:
        # Enforce the minimum independent groups required by the data gates:
        # 3 train, 1 validation, and 2 test.
        test_count = max(2, round(len(groups) * 0.2))
        val_count = max(1, round(len(groups) * 0.2))
        while len(groups) - test_count - val_count < 3:
            if val_count > 1:
                val_count -= 1
            elif test_count > 2:
                test_count -= 1
            else:
                break
        split_by_group = {}
        for index, group in enumerate(groups):
            split_by_group[group] = "test" if index < test_count else "val" if index < test_count + val_count else "train"
    else:
        split_by_group = {group: "train" for group in groups}
    for record in records:
        record["user_group"] = uf.find(record["owner_id"])
        record["split"] = split_by_group[record["user_group"]]
        record["reviewed_positive_events"] = bool(record.get("independent_event_review", {}).get("verified_positive_events"))
        record["consent_version"] = record.get("consent_version", "event-training-v1")
        # Do not retain raw account IDs after split assignment.
        record.pop("owner_id", None)
        record.pop("raw_video_sha", None)
        record.pop("fingerprints", None)
        record.pop("document", None)
        record.pop("record_id", None)
    return records


def coverage_summary(records):
    summary = {}
    for split in ("train", "val", "test"):
        rows = [record for record in records if record["split"] == split]
        summary[split] = {"users": len({record["user_pid"] for record in rows}), "videos": len(rows), "events": {}, "negative_seconds": {}}
        for code in EVENT_CODES:
            positives = [(record, event) for record in rows for event in record["events"] if event["event"] == code]
            summary[split]["events"][code] = {
                "count": len(positives),
                "users": len({record["user_pid"] for record, _ in positives}),
            }
            negative_rows = []
            negative_users = set()
            for record in rows:
                event_times = [event["time_s"] for event in record["events"] if event["event"] == code]
                if code in record["absent_codes"]:
                    negative_seconds = record["duration_s"]
                elif event_times and record.get("reviewed_positive_events"):
                    covered = []
                    for time_s in event_times:
                        covered.append((max(0, time_s - UNCERTAIN_MARGIN_S), min(record["duration_s"], time_s + UNCERTAIN_MARGIN_S)))
                    covered.sort()
                    covered_seconds = 0.0
                    end = -1.0
                    for start, stop in covered:
                        if stop <= end:
                            continue
                        covered_seconds += max(0, stop - max(start, end))
                        end = stop
                    negative_seconds = max(0, record["duration_s"] - covered_seconds)
                else:
                    negative_seconds = 0.0
                if negative_seconds > 0:
                    negative_rows.append((record, negative_seconds))
                    negative_users.add(record["user_pid"])
            seconds = sum(value for _, value in negative_rows)
            largest = max((value for _, value in negative_rows), default=0.0)
            summary[split]["negative_seconds"][code] = {
                "seconds": round(seconds, 2),
                "users": len(negative_users),
                "videos": len(negative_rows),
                "largest_video_share": round(largest / seconds, 4) if seconds else 0,
            }
    return summary


def apply_gates(summary):
    failures = []
    for code in EVENT_CODES:
        for split, gate in GATES.items():
            data = summary[split]
            positives = data["events"][code]
            negatives = data["negative_seconds"][code]
            if positives["count"] < gate["positive_events"] or positives["users"] < gate["users"]:
                failures.append(f"{code}/{split}: positive events {positives['count']} (users {positives['users']}) < {gate['positive_events']} / {gate['users']}")
            if (negatives["seconds"] < gate["negative_minutes"] * 60 or negatives["users"] < gate["negative_users"] or
                negatives["videos"] < gate["negative_videos"] or negatives["largest_video_share"] > 0.5):
                failures.append(f"{code}/{split}: verified negative coverage {negatives['seconds']:.0f}s, {negatives['videos']} videos, {negatives['users']} users, largest share {negatives['largest_video_share']:.0%}; gate is {gate['negative_minutes']}m / {gate['negative_videos']} videos / {gate['negative_users']} users / max 50% per video")
    if summary["train"]["users"] < 3 or summary["val"]["users"] < 1 or summary["test"]["users"] < 2:
        failures.append("user-disjoint split lacks 3 train / 1 val / 2 test participant groups")
    return failures


def nearest_frame(video_path, time_s, fps, duration_s):
    cap = cv2.VideoCapture(str(video_path))
    cap.set(cv2.CAP_PROP_POS_MSEC, min(max(time_s, 0), max(0, duration_s - 1 / fps)) * 1000)
    ok, frame = cap.read()
    actual_time = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0) / 1000
    cap.release()
    if not ok:
        return None, None
    # OpenCV may report the presentation time of the next frame after read.
    actual_time = max(0.0, actual_time - 1 / fps)
    return frame, actual_time


def sample_labels(record, time_s):
    labels = [-1.0] * len(EVENT_CODES)
    for code in EVENT_CODES:
        distances = [abs(event["time_s"] - time_s) for event in record["events"] if event["event"] == code]
        index = EVENT_INDEX[code]
        if distances and min(distances) <= POSITIVE_TOLERANCE_S:
            labels[index] = 1.0
        elif (distances and min(distances) > UNCERTAIN_MARGIN_S) or code in record["absent_codes"]:
            labels[index] = 0.0
    for code in record["absent_codes"]:
        labels[EVENT_INDEX[code]] = 0.0
    return labels


def frame_times(record):
    step = 1.0 / SAMPLE_HZ
    grid = [round(index * step, 4) for index in range(int(record["duration_s"] * SAMPLE_HZ) + 1)
            if index * step < record["duration_s"]]
    times = sorted(set(grid + [event["time_s"] for event in record["events"]]))
    return [(time_s, any(abs(time_s - sample_s) < 0.0001 for sample_s in grid)) for time_s in times]


def create_export(records, output, key, seed, code_sha, exploratory):
    output.mkdir(parents=True, exist_ok=False, mode=0o700)
    os.chmod(output, 0o700)
    samples_dir = output / "samples"
    samples_dir.mkdir(mode=0o700)
    manifest_lines = []
    event_lines = []
    lineage_records = []
    counts = Counter()
    for record in records:
        record["reviewed_positive_events"] = bool(record.get("independent_event_review", {}).get("verified_positive_events"))
        lineage_records.append({"record_id_hmac": record["record_pid"], "user_group_hmac": pseudonym(key, "group", record["user_group"]),
                                "video_group_hmac": record["video_pid"], "split": record["split"],
                                "consent_version": record.get("consent_version", "event-training-v1"),
                                "consent_status": "opted_in", "annotation_review": "complete",
                                "independent_review": "verified"})
        event_lines.append(json.dumps({"record_id_hmac": record["record_pid"], "split": record["split"],
                                       "duration_s": record["duration_s"], "events": record["events"],
                                       "verified_absent_events": sorted(record["absent_codes"])}, separators=(",", ":")))
        for time_s, evaluation_frame in frame_times(record):
            labels = sample_labels(record, time_s)
            if all(label < 0 for label in labels):
                continue
            frame, actual_time = nearest_frame(record["video_path"], time_s, record["fps"], record["duration_s"])
            if frame is None or actual_time is None:
                counts["unreadable_samples"] += 1
                continue
            if any(label == 1 and abs(actual_time - time_s) > max(POSITIVE_TOLERANCE_S, 1 / record["fps"]) for label in labels):
                counts["positive_seek_miss"] += 1
                continue
            sample_id = pseudonym(key, "sample", f"{record['record_pid']}:{time_s:.4f}")
            filename = f"{sample_id}.jpg"
            image_path = samples_dir / filename
            resized = cv2.resize(frame, (128, 128), interpolation=cv2.INTER_AREA)
            if not cv2.imwrite(str(image_path), resized, [cv2.IMWRITE_JPEG_QUALITY, 88]):
                counts["write_failures"] += 1
                continue
            os.chmod(image_path, 0o600)
            item = {"sample_id": sample_id, "image": f"samples/{filename}", "record_id_hmac": record["record_pid"],
                    "user_group_hmac": pseudonym(key, "group", record["user_group"]), "video_group_hmac": record["video_pid"],
                    "split": record["split"], "time_s": round(actual_time, 4), "evaluation_frame": evaluation_frame,
                    "labels": labels}
            manifest_lines.append(json.dumps(item, separators=(",", ":")))
            for index, label in enumerate(labels):
                if label >= 0:
                    counts[f"{EVENT_CODES[index]}:{'positive' if label else 'negative'}:{record['split']}"] += 1
    safe_write(output / "manifest.jsonl", "\n".join(manifest_lines) + ("\n" if manifest_lines else ""))
    safe_write(output / "events.jsonl", "\n".join(event_lines) + ("\n" if event_lines else ""))
    safe_write(output / "lineage.json", json.dumps({"schema_version": 1, "records": lineage_records}, ensure_ascii=False, indent=2) + "\n")
    return counts


class EventFrameDataset(Dataset):
    def __init__(self, run_dir, split, evaluation_only=False):
        self.run_dir = Path(run_dir)
        self.rows = []
        for line in (self.run_dir / "manifest.jsonl").read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            if row.get("split") == split and (not evaluation_only or row.get("evaluation_frame") is True):
                self.rows.append(row)
        if not self.rows:
            raise RuntimeError(f"{split} split に学習サンプルがありません")
        grouped = defaultdict(list)
        for index, row in enumerate(self.rows):
            grouped[row["record_id_hmac"]].append((float(row["time_s"]), index))
        self.context_indices = []
        for index, row in enumerate(self.rows):
            sequence = grouped[row["record_id_hmac"]]
            times = [item[0] for item in sequence]
            center = float(row["time_s"])
            context = []
            for target in (center - 0.2, center, center + 0.2):
                position = bisect.bisect_left(times, target)
                candidates = sequence[max(0, position - 1):min(len(sequence), position + 1)]
                context.append(min(candidates, key=lambda item: abs(item[0] - target))[1])
            self.context_indices.append(context)

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, index):
        row = self.rows[index]
        frames = []
        for frame_index in self.context_indices[index]:
            frame_row = self.rows[frame_index]
            image = cv2.imread(str(self.run_dir / frame_row["image"]), cv2.IMREAD_COLOR)
            if image is None:
                raise RuntimeError(f"画像を読み込めません: {frame_row['sample_id']}")
            image = cv2.cvtColor(image, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
            frames.append(image.transpose(2, 0, 1))
        image = np.concatenate(frames, axis=0).astype(np.float32)
        labels = np.asarray(row["labels"], dtype=np.float32)
        mask = (labels >= 0).astype(np.float32)
        labels = np.maximum(labels, 0)
        return torch.from_numpy(image.copy()), torch.from_numpy(labels), torch.from_numpy(mask)


class EventFrameNet(nn.Module):
    """Offline temporal-window classifier; one logit per event, with masked labels."""

    def __init__(self):
        super().__init__()
        self.features = nn.Sequential(
            nn.Conv2d(9, 16, 3, padding=1), nn.ReLU(inplace=True), nn.MaxPool2d(2),
            nn.Conv2d(16, 32, 3, padding=1), nn.ReLU(inplace=True), nn.MaxPool2d(2),
            nn.Conv2d(32, 64, 3, padding=1), nn.ReLU(inplace=True), nn.AdaptiveAvgPool2d(1),
        )
        self.head = nn.Linear(64, len(EVENT_CODES))

    def forward(self, x):
        return self.head(self.features(x).flatten(1))


def infer_dataset(model, dataset, device, batch_size):
    loader = DataLoader(dataset, batch_size=batch_size, shuffle=False, num_workers=0)
    probabilities = []
    model.eval()
    with torch.no_grad():
        for images, _labels, _mask in loader:
            logits = model(images.to(device))
            probabilities.extend(torch.sigmoid(logits).cpu().numpy())
    return np.asarray(probabilities, dtype=np.float32)


def decode_peaks(times, scores, threshold, min_separation_s=0.25):
    if len(times) == 0:
        return []
    order = np.argsort(np.asarray(times, dtype=np.float64))
    times = np.asarray(times, dtype=np.float64)[order]
    scores = np.asarray(scores, dtype=np.float64)[order]
    candidates = []
    for index, score in enumerate(scores):
        if score < threshold:
            continue
        left = scores[index - 1] if index > 0 and times[index] - times[index - 1] <= 0.41 else -np.inf
        right = scores[index + 1] if index + 1 < len(scores) and times[index + 1] - times[index] <= 0.41 else -np.inf
        if score > left and score >= right:
            candidates.append((float(score), float(times[index])))
    candidates.sort(key=lambda item: (-item[0], item[1]))
    selected = []
    for score, time_s in candidates:
        if all(abs(time_s - kept_time) >= min_separation_s for _kept_score, kept_time in selected):
            selected.append((score, time_s))
    return [{"time_s": time_s, "score": score} for score, time_s in sorted(selected, key=lambda item: item[1])]


def best_event_matching(truth_times, predicted_times, tolerance_s):
    """Maximize one-to-one matches, then minimize total absolute timing error."""
    truth = sorted(float(value) for value in truth_times)
    predicted = sorted(float(value) for value in predicted_times)
    empty = (0, 0.0, ())
    table = [[empty for _ in range(len(predicted) + 1)] for _ in range(len(truth) + 1)]

    def better(left, right):
        if left[0] != right[0]:
            return left if left[0] > right[0] else right
        if abs(left[1] - right[1]) > 1e-12:
            return left if left[1] < right[1] else right
        return left

    for i in range(1, len(truth) + 1):
        for j in range(1, len(predicted) + 1):
            best = better(table[i - 1][j], table[i][j - 1])
            error = abs(truth[i - 1] - predicted[j - 1])
            if error <= tolerance_s:
                previous = table[i - 1][j - 1]
                matched = (previous[0] + 1, previous[1] + error,
                           previous[2] + ((truth[i - 1], predicted[j - 1], error),))
                best = better(best, matched)
            table[i][j] = best
    return list(table[-1][-1][2])


def read_event_truths(dataset_dir, split):
    truths = {}
    with (dataset_dir / "events.jsonl").open(encoding="utf-8") as stream:
        for line in stream:
            row = json.loads(line)
            if row.get("split") == split:
                truths[row["record_id_hmac"]] = row
    if not truths:
        raise RuntimeError(f"{split} split にイベント正解データがありません")
    return truths


def score_event_code(truths, rows, probabilities, code, threshold, tolerance_s):
    index = EVENT_INDEX[code]
    pred_rows = defaultdict(list)
    for row, vector in zip(rows, probabilities):
        pred_rows[row["record_id_hmac"]].append((float(row["time_s"]), float(vector[index])))

    true_events = []
    matched_events = []
    false_positives = []
    ignored_unknown = 0
    negative_seconds = 0.0
    for record_id, record in truths.items():
        actual_times = [float(event["time_s"]) for event in record["events"] if event["event"] == code]
        true_events.extend((record_id, value) for value in actual_times)
        pairs = pred_rows.get(record_id, [])
        decoded = decode_peaks([time_s for time_s, _ in pairs], [score for _, score in pairs], threshold)
        if actual_times:
            covered = []
            for time_s in actual_times:
                covered.append((max(0.0, time_s - UNCERTAIN_MARGIN_S), min(float(record["duration_s"]), time_s + UNCERTAIN_MARGIN_S)))
            covered.sort()
            covered_total = 0.0
            end = -1.0
            for start, stop in covered:
                if stop > end:
                    covered_total += max(0.0, stop - max(start, end))
                    end = stop
            negative_seconds += max(0.0, float(record["duration_s"]) - covered_total)
        elif code in record["verified_absent_events"]:
            negative_seconds += float(record["duration_s"])

        matches = best_event_matching(actual_times, [event["time_s"] for event in decoded], tolerance_s)
        matched_events.extend((record_id, *pair) for pair in matches)
        matched_pred_times = {pair[1] for pair in matches}
        for event in decoded:
            if event["time_s"] in matched_pred_times:
                continue
            if actual_times:
                uncertain = any(abs(event["time_s"] - truth_time) <= UNCERTAIN_MARGIN_S for truth_time in actual_times)
                if uncertain:
                    ignored_unknown += 1
                    continue
                false_positives.append((record_id, event["time_s"]))
            elif code in record["verified_absent_events"]:
                false_positives.append((record_id, event["time_s"]))
            else:
                ignored_unknown += 1

    tp = len(matched_events)
    fp = len(false_positives)
    fn = len(true_events) - tp
    precision = tp / (tp + fp) if tp + fp else None
    recall = tp / (tp + fn) if tp + fn else None
    f1 = (2 * precision * recall / (precision + recall)) if precision is not None and recall is not None and precision + recall else 0.0 if precision is not None and recall is not None else None
    errors = [row[3] for row in matched_events]
    return {"tolerance_s": tolerance_s, "tp": tp, "fp": fp, "fn": fn,
            "precision": round(precision, 4) if precision is not None else None,
            "recall": round(recall, 4) if recall is not None else None,
            "f1": round(f1, 4) if f1 is not None else None,
            "false_positives_per_negative_minute": round(fp / (negative_seconds / 60), 4) if negative_seconds > 0 else None,
            "verified_negative_minutes": round(negative_seconds / 60, 3), "ignored_unknown_predictions": ignored_unknown,
            "median_abs_timing_error_s": round(float(np.median(errors)), 4) if errors else None,
            "p90_abs_timing_error_s": round(float(np.percentile(errors, 90)), 4) if errors else None}


def evaluate_detector(model, dataset_dir, device, batch_size, thresholds):
    val_truths = read_event_truths(dataset_dir, "val")
    val_data = EventFrameDataset(dataset_dir, "val", evaluation_only=True)
    val_probabilities = infer_dataset(model, val_data, device, batch_size)
    val_rows = val_data.rows
    chosen_thresholds = {}
    for code in EVENT_CODES:
        scores = []
        for threshold in np.arange(0.05, 0.96, 0.05):
            result = score_event_code(val_truths, val_rows, val_probabilities, code, float(threshold), 0.25)
            scores.append((result["f1"] if result["f1"] is not None else -1.0, result["precision"] or 0.0,
                           float(threshold)))
        chosen_thresholds[code] = max(scores)[2]

    test_truths = read_event_truths(dataset_dir, "test")
    test_data = EventFrameDataset(dataset_dir, "test", evaluation_only=True)
    test_probabilities = infer_dataset(model, test_data, device, batch_size)
    failures = set(json.loads((dataset_dir / "dataset.json").read_text(encoding="utf-8")).get("gate_failures", []))
    global_gate_ok = not any("user-disjoint split lacks" in item for item in failures)
    results = {}
    for code in EVENT_CODES:
        eligible = global_gate_ok and not any(item.startswith(f"{code}/") for item in failures)
        results[code] = {"threshold_from_validation_f1_at_0_25s": chosen_thresholds[code],
                         "status": "internal_evaluation" if eligible else "exploratory_only_data_gate_not_met",
                         "test": {f"plus_minus_{tolerance:g}s": score_event_code(
                             test_truths, test_data.rows, test_probabilities, code, chosen_thresholds[code], tolerance)
                             for tolerance in (0.1, 0.25, 0.5)}}
    return chosen_thresholds, results


def current_consent_map(records_dir, key):
    current = {}
    if not records_dir.is_dir():
        raise RuntimeError(f"元 records ディレクトリがなく、同意状態を照合できません: {records_dir}")
    for record_dir in records_dir.iterdir():
        if not record_dir.is_dir():
            continue
        try:
            document = json.loads((record_dir / "flags.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        current[pseudonym(key, "record", record_dir.name)] = document.get("training_consent", {}).get("opted_in") is True
    return current


def assert_no_withdrawals(run_dir, records_dir, key):
    try:
        lineage = json.loads((run_dir / "lineage.json").read_text(encoding="utf-8"))
        metadata_path = run_dir / "dataset.json"
        metadata = json.loads(metadata_path.read_text(encoding="utf-8")) if metadata_path.is_file() else {}
        if (run_dir / "INVALIDATED.txt").exists():
            raise RuntimeError("この dataset は撤回により無効化済みです")
        if lineage.get("schema_version") != 1 or not isinstance(lineage.get("records"), list) or not lineage["records"]:
            raise RuntimeError("lineage の schema または record 一覧が不正/空です")
        lineage_ids = [row.get("record_id_hmac") for row in lineage["records"] if isinstance(row, dict)]
        if (len(lineage_ids) != len(lineage["records"]) or len(set(lineage_ids)) != len(lineage_ids) or
            any(not isinstance(value, str) or not value.startswith("r-") for value in lineage_ids)):
            raise RuntimeError("lineage の record ID が欠落または重複しています")
        manifest_path = run_dir / "manifest.jsonl"
        if manifest_path.is_file():
            manifest_ids = set()
            with manifest_path.open(encoding="utf-8") as stream:
                for line in stream:
                    row = json.loads(line)
                    record_id = row.get("record_id_hmac")
                    if not isinstance(record_id, str) or record_id not in lineage_ids:
                        raise RuntimeError("manifest と lineage の記録 ID が一致しません")
                    manifest_ids.add(record_id)
            if manifest_ids != set(lineage_ids):
                raise RuntimeError("lineage にある記録が manifest から欠落しています")
            if not (run_dir / "events.jsonl").is_file() or not metadata:
                raise RuntimeError("dataset の event manifest または metadata がありません")
            event_rows = [json.loads(line) for line in (run_dir / "events.jsonl").read_text(encoding="utf-8").splitlines()]
            event_ids = {row.get("record_id_hmac") for row in event_rows}
            if event_ids != set(lineage_ids) or len(event_rows) != len(event_ids):
                raise RuntimeError("events manifest と lineage の記録 ID が一致しません")
            split_by_record = {row["record_id_hmac"]: row["split"] for row in event_rows}
            if any(row.get("split") != split_by_record.get(row.get("record_id_hmac")) for row in
                   (json.loads(line) for line in manifest_path.read_text(encoding="utf-8").splitlines())):
                raise RuntimeError("frame manifest と event manifest の split が一致しません")
            if metadata.get("dataset_id") != run_dir.name:
                raise RuntimeError("dataset metadata の ID が配置先と一致しません")
        elif not (run_dir / "best.pt").is_file():
            raise RuntimeError("dataset/model の frame manifest または model checkpoint がありません")
        current = current_consent_map(records_dir, key)
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as error:
        raise RuntimeError(f"同意来歴を照合できないため学習を停止しました: {error}") from error
    affected = [record.get("record_id_hmac") for record in lineage.get("records", [])
                if not current.get(record.get("record_id_hmac"), False)]
    if affected:
        raise RuntimeError(f"撤回済み/欠落記録が {len(affected)} 件あります。成果物を無効化し、最新同意状態で再 export してください。")


def train_events(args, key):
    run_dir = Path(args.dataset).resolve()
    metadata = json.loads((run_dir / "dataset.json").read_text(encoding="utf-8"))
    if not args.exploratory:
        raise RuntimeError("このフレーム分類器はイベント時刻の評価未実装のため探索実験専用です。--exploratory を指定してください。")
    assert_no_withdrawals(run_dir, args.records_dir.resolve(), key)
    train_data = EventFrameDataset(run_dir, "train")
    val_data = EventFrameDataset(run_dir, "val")
    torch.manual_seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")
    train_loader = DataLoader(train_data, batch_size=args.batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_data, batch_size=args.batch_size, shuffle=False, num_workers=0)
    model = EventFrameNet().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr)
    loss_fn = nn.BCEWithLogitsLoss(reduction="none")
    output = ROOT / "runs" / "events" / datetime.now().strftime("%Y%m%d_%H%M%S")
    output.mkdir(parents=True, exist_ok=False, mode=0o700)
    os.chmod(output, 0o700)
    best = float("inf")
    metrics_path = output / "metrics.jsonl"
    for epoch in range(1, args.epochs + 1):
        model.train()
        train_losses = []
        for images, labels, mask in train_loader:
            images, labels, mask = images.to(device), labels.to(device), mask.to(device)
            optimizer.zero_grad(set_to_none=True)
            losses = loss_fn(model(images), labels) * mask
            loss = losses.sum() / mask.sum().clamp(min=1)
            loss.backward()
            optimizer.step()
            train_losses.append(float(loss.detach().cpu()))
        model.eval()
        val_losses = []
        with torch.no_grad():
            for images, labels, mask in val_loader:
                losses = loss_fn(model(images.to(device)), labels.to(device)) * mask.to(device)
                val_losses.append(float((losses.sum() / mask.to(device).sum().clamp(min=1)).cpu()))
        metric = {"epoch": epoch, "train_masked_bce": float(np.mean(train_losses)),
                  "val_masked_bce": float(np.mean(val_losses)), "status": "exploratory_only",
                  "device": str(device)}
        with metrics_path.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(metric) + "\n")
        os.chmod(metrics_path, 0o600)
        print(json.dumps(metric, ensure_ascii=False))
        if metric["val_masked_bce"] < best:
            best = metric["val_masked_bce"]
            torch.save({"model": model.state_dict(), "event_codes": EVENT_CODES, "metrics": metric,
                        "dataset_id": metadata["dataset_id"], "purpose": "offline frame classifier baseline; not event timing validated"},
                       output / "best.pt")
            os.chmod(output / "best.pt", 0o600)
    try:
        assert_no_withdrawals(run_dir, args.records_dir.resolve(), key)
    except RuntimeError as error:
        (output / "best.pt").unlink(missing_ok=True)
        safe_write(output / "INVALIDATED.txt", f"同意状態が学習中に変化したため無効化しました。{error}\n")
        safe_write(run_dir / "INVALIDATED.txt", f"学習中の同意撤回または来歴不整合により無効化しました。{error}\n")
        raise
    safe_write(output / "lineage.json", (run_dir / "lineage.json").read_text(encoding="utf-8"))
    print(f"保存先: {output} (exploratory frame classifier; event timing is unvalidated; production integration is disabled)")


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inspect", "export"):
        command = commands.add_parser(name)
        command.add_argument("--records-dir", type=Path, default=Path(os.environ.get("UPLOAD_DIR", "./uploads")) / "records")
        command.add_argument("--seed", type=int, default=29)
        command.add_argument("--output", type=Path)
        command.add_argument("--exploratory", action="store_true", help="不足データでの実験用出力（性能主張は禁止）")
    training = commands.add_parser("train-events", help="frame classifier baseline; does not validate event timing")
    training.add_argument("--dataset", type=Path, required=True)
    training.add_argument("--epochs", type=int, default=12)
    training.add_argument("--batch-size", type=int, default=16)
    training.add_argument("--lr", type=float, default=1e-3)
    training.add_argument("--seed", type=int, default=7)
    training.add_argument("--exploratory", action="store_true")
    training.add_argument("--records-dir", type=Path, default=Path(os.environ.get("UPLOAD_DIR", "./uploads")) / "records")
    audit = commands.add_parser("audit-withdrawals", help="find withdrawn records present in a dataset lineage")
    audit.add_argument("--dataset", type=Path, required=True)
    audit.add_argument("--records-dir", type=Path, default=Path(os.environ.get("UPLOAD_DIR", "./uploads")) / "records")
    return parser.parse_args()


def main():
    args = parse_args()
    key = read_key()
    if args.command == "train-events":
        train_events(args, key)
        return
    if args.command == "audit-withdrawals":
        run_dir = args.dataset.resolve()
        if (run_dir / "INVALIDATED.txt").exists():
            print(json.dumps({"dataset_id": run_dir.name, "status": "already invalidated; do not use"}, ensure_ascii=False))
            raise SystemExit(2)
        lineage = json.loads((run_dir / "lineage.json").read_text(encoding="utf-8"))
        lineage_records = lineage.get("records")
        if (lineage.get("schema_version") != 1 or not isinstance(lineage_records, list) or not lineage_records or
            any(not isinstance(row, dict) or not isinstance(row.get("record_id_hmac"), str) or
                not row["record_id_hmac"].startswith("r-") for row in lineage_records)):
            raise RuntimeError("lineage が空または不正なため撤回監査を完了できません")
        if (run_dir / "manifest.jsonl").is_file():
            manifest_ids = set()
            with (run_dir / "manifest.jsonl").open(encoding="utf-8") as stream:
                for line in stream:
                    record_id = json.loads(line).get("record_id_hmac")
                    if not isinstance(record_id, str):
                        raise RuntimeError("manifest に記録 ID がありません")
                    manifest_ids.add(record_id)
            if manifest_ids != {row["record_id_hmac"] for row in lineage_records}:
                raise RuntimeError("manifest と lineage の記録 ID が一致しません")
        current = current_consent_map(args.records_dir, key)
        revoked = sum(1 for record in lineage_records if not current.get(record["record_id_hmac"], False))
        print(json.dumps({"dataset_id": run_dir.name, "revoked_or_missing_records": revoked,
                          "status": "invalidate and rebuild before use" if revoked else "no withdrawal found"}, ensure_ascii=False))
        if revoked:
            raise SystemExit(2)
        return

    records_dir = args.records_dir.resolve()
    accepted, skipped = scan_records(records_dir, key)
    if not accepted:
        print(json.dumps({"eligible_records": 0, "skipped": dict(skipped), "message": "同意・二段階レビュー済み記録がありません。"}, ensure_ascii=False))
        return
    records = assign_splits(accepted, args.seed)
    summary = coverage_summary(records)
    failures = apply_gates(summary)
    eligible = not failures
    print(json.dumps({"eligible_records": len(records), "skipped": dict(skipped), "coverage": summary,
                      "minimum_data_gates_met": eligible, "eligible_for_performance_evaluation": False, "gate_failures": failures,
                      "status": "exploratory_only" if not eligible else "eligible_internal_baseline"}, ensure_ascii=False, indent=2))
    if args.command == "inspect":
        return
    if args.output:
        output = args.output.resolve()
    else:
        output = ROOT / "data" / "events" / f"export_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    if output == records_dir or records_dir in output.parents or output in records_dir.parents:
        raise RuntimeError("Export output and source records must be separate directories.")
    if args.exploratory and not eligible:
        status = "exploratory_only"
    else:
        status = "exploratory_only" if args.exploratory else "data_gates_met_event_metrics_missing" if eligible else "not_eligible_for_performance_evaluation"
    code_sha = "unknown"
    try:
        code_sha = subprocess.run(["git", "rev-parse", "HEAD"], cwd=PROJECT_ROOT, check=True,
                                  capture_output=True, text=True, timeout=5).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    counts = create_export(records, output, key, args.seed, code_sha, args.exploratory)
    dataset_meta = {"schema_version": 1, "dataset_id": output.name, "created_at": utc_now(),
                    "status": status, "minimum_data_gates_met": eligible, "eligible_for_performance_evaluation": False,
                    "event_codes": EVENT_CODES, "sample_hz": SAMPLE_HZ,
                    "positive_tolerance_s": POSITIVE_TOLERANCE_S, "uncertain_margin_s": UNCERTAIN_MARGIN_S,
                    "split_seed": args.seed, "coverage": summary, "gate_failures": failures,
                    "sample_counts": dict(counts), "skipped_reasons": dict(skipped), "code_commit": code_sha,
                    "output_format": "anonymized frame samples and HMAC-only lineage; local restricted use",
                    "evaluation_note": "Frame-level masked BCE only; fixed-tolerance event detection metrics are not implemented. No event-detection performance claim is permitted."}
    safe_write(output / "dataset.json", json.dumps(dataset_meta, ensure_ascii=False, indent=2) + "\n")
    print(f"Export: {output} ({status})")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"エラー: {error}", file=sys.stderr)
        raise SystemExit(1)
