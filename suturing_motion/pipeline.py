#!/usr/bin/env python3
"""Rights-aware dataset intake and supervised image-motion training CLI."""

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

import cv2
import numpy as np
import requests
import torch
from torch import nn
from torch.utils.data import DataLoader, Dataset

from model import MotionNet, endpoint_error

ROOT = Path(__file__).resolve().parent
SOURCES = ROOT / "sources.json"
MANIFEST = ROOT / "data" / "manifest.jsonl"
VIDEO_HOST_BLOCKLIST = {"youtube.com", "www.youtube.com", "youtu.be", "vimeo.com", "www.vimeo.com"}


def read_sources():
    if not SOURCES.exists():
        raise RuntimeError("sources.json がありません。README の手順で作成してください。")
    data = json.loads(SOURCES.read_text(encoding="utf-8"))
    if not isinstance(data.get("sources"), list):
        raise ValueError("sources.json は sources 配列を含む必要があります")
    return data["sources"]


def validate_source(source, require_approval=False):
    required = ("id", "title", "landing_page", "license_name", "license_url", "rights_basis")
    missing = [key for key in required if not source.get(key)]
    if missing:
        raise ValueError(f"{source.get('id', '(unknown)')}: 必須項目がありません: {', '.join(missing)}")
    if not re.fullmatch(r"[A-Za-z0-9_-]+", source["id"]):
        raise ValueError(f"不正な source id: {source['id']}")
    for field in ("landing_page", "license_url"):
        parsed = urlparse(source[field])
        if parsed.scheme != "https" or not parsed.netloc:
            raise ValueError(f"{source['id']}: {field} は HTTPS URL が必要です")
    if require_approval:
        if source.get("rights_basis") != "approved" or source.get("approved_for_download") is not True:
            raise ValueError(f"{source['id']}: ダウンロード利用が明示承認されていません")
        if not source.get("approved_by") or not source.get("approved_date"):
            raise ValueError(f"{source['id']}: approved_by と approved_date が必要です")
    for item in source.get("downloads", []):
        url = item.get("url", "")
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
        if parsed.scheme != "https" or not parsed.netloc:
            raise ValueError(f"{source['id']}: download URL は HTTPS が必要です")
        if host in VIDEO_HOST_BLOCKLIST:
            raise ValueError(f"{source['id']}: 動画プラットフォーム URL は取得対象にできません")
        if not item.get("filename") or Path(item["filename"]).name != item["filename"]:
            raise ValueError(f"{source['id']}: downloads.filename はファイル名だけを指定してください")


def validate_all(_args):
    sources = read_sources()
    ids = set()
    for source in sources:
        validate_source(source)
        if source["id"] in ids:
            raise ValueError(f"重複した source id: {source['id']}")
        ids.add(source["id"])
    print(f"{len(sources)} 件のソース登録を検証しました（権利承認済みとは限りません）。")


def append_manifest(record):
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    with MANIFEST.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(record, ensure_ascii=False) + "\n")


def fetch(_args):
    for source in read_sources():
        validate_source(source, require_approval=True)
        for item in source.get("downloads", []):
            target_dir = ROOT / "data" / "raw" / source["id"]
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / item["filename"]
            digest = hashlib.sha256()
            size = 0
            with requests.get(item["url"], stream=True, timeout=(15, 180), allow_redirects=True) as response:
                response.raise_for_status()
                final_host = (urlparse(response.url).hostname or "").lower()
                if final_host in VIDEO_HOST_BLOCKLIST:
                    raise ValueError(f"動画プラットフォームへのリダイレクトを拒否: {response.url}")
                with target.open("wb") as out:
                    for chunk in response.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            out.write(chunk)
                            digest.update(chunk)
                            size += len(chunk)
            expected = item.get("sha256")
            actual = digest.hexdigest()
            if expected and expected.lower() != actual:
                target.unlink(missing_ok=True)
                raise ValueError(f"チェックサム不一致: {source['id']}/{item['filename']}")
            append_manifest({"source_id": source["id"], "title": source["title"],
                             "landing_page": source["landing_page"], "license_name": source["license_name"],
                             "license_url": source["license_url"], "rights_basis": source["rights_basis"],
                             "approved_by": source["approved_by"], "approved_date": source["approved_date"],
                             "url": item["url"], "file": str(target.relative_to(ROOT)), "bytes": size,
                             "sha256": actual, "retrieved_at": datetime.now(timezone.utc).isoformat()})
            print(f"取得: {target} ({size} bytes, sha256 {actual})")


def extract(args):
    source = args.source
    input_dir = ROOT / "data" / "raw" / source
    if not input_dir.is_dir():
        raise FileNotFoundError(f"動画フォルダがありません: {input_dir}")
    output_dir = ROOT / "data" / "frames" / source
    output_dir.mkdir(parents=True, exist_ok=True)
    extensions = {".mp4", ".mov", ".avi", ".mkv", ".m4v"}
    videos = sorted(path for path in input_dir.rglob("*") if path.suffix.lower() in extensions)
    if not videos:
        raise RuntimeError(f"動画ファイルがありません: {input_dir}")
    for video in videos:
        cap = cv2.VideoCapture(str(video))
        if not cap.isOpened():
            print(f"スキップ（読込不可）: {video}", file=sys.stderr)
            continue
        stem = re.sub(r"[^A-Za-z0-9_-]", "_", video.stem)
        frame_no = 0
        saved = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            if frame_no % args.stride == 0:
                cv2.imwrite(str(output_dir / f"{stem}_{frame_no:08d}.jpg"), frame,
                            [cv2.IMWRITE_JPEG_QUALITY, 95])
                saved += 1
            frame_no += 1
        cap.release()
        print(f"抽出: {video.name}: {saved} frames")


def make_synthetic(args):
    """Create labeled image pairs with smooth, known pixel displacements."""
    rng = np.random.default_rng(args.seed)
    height = width = 128
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    base_dir = ROOT / "data" / "pairs"
    for split in ("train", "val"):
        (base_dir / split).mkdir(parents=True, exist_ok=True)
    for index in range(args.count):
        # Low-contrast, irregular tissue-like texture plus sparse surface markers.
        coarse = rng.normal(0, 1, (16, 16)).astype(np.float32)
        texture = cv2.resize(coarse, (width, height), interpolation=cv2.INTER_CUBIC)
        texture = cv2.GaussianBlur(texture, (0, 0), 2.0)
        texture = (texture - texture.min()) / (texture.max() - texture.min() + 1e-6)
        image = np.stack([
            135 + texture * 65 + rng.normal(0, 5, (height, width)),
            72 + texture * 38 + rng.normal(0, 4, (height, width)),
            70 + texture * 32 + rng.normal(0, 4, (height, width)),
        ], axis=2).clip(0, 255).astype(np.uint8)
        for _ in range(int(rng.integers(8, 20))):
            cx, cy = int(rng.integers(5, width - 5)), int(rng.integers(5, height - 5))
            radius = int(rng.integers(1, 3))
            cv2.circle(image, (cx, cy), radius, (190, 130, 120), -1, cv2.LINE_AA)

        grid = 9
        control_x = rng.normal(0, 1.5, (grid, grid)).astype(np.float32)
        control_y = rng.normal(0, 1.5, (grid, grid)).astype(np.float32)
        dx = cv2.resize(control_x, (width, height), interpolation=cv2.INTER_CUBIC)
        dy = cv2.resize(control_y, (width, height), interpolation=cv2.INTER_CUBIC)
        # Add a localized pull to mimic needle/tissue interaction.
        cx, cy = rng.uniform(24, 104), rng.uniform(24, 104)
        amp = rng.uniform(-5, 5)
        radius2 = rng.uniform(250, 900)
        bump = amp * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / radius2)
        dx += bump * (cx - xx) / (np.sqrt((cx - xx) ** 2 + (cy - yy) ** 2) + 1)
        dy += bump * (cy - yy) / (np.sqrt((cx - xx) ** 2 + (cy - yy) ** 2) + 1)
        image1 = cv2.remap(image, xx - dx, yy - dy, cv2.INTER_LINEAR,
                           borderMode=cv2.BORDER_REFLECT)
        flow = np.stack((dx, dy), axis=2).astype(np.float32)
        split = "val" if index % 5 == 0 else "train"
        np.savez_compressed(base_dir / split / f"synthetic_{index:04d}.npz",
                            image0=image, image1=image1, flow=flow)
    print(f"{args.count} synthetic labeled frame pairs generated; split by sample into train/val.")


class PairDataset(Dataset):
    def __init__(self, directory):
        self.files = sorted(Path(directory).glob("*.npz"))
        if not self.files:
            raise FileNotFoundError(f"npz 学習データがありません: {directory}")

    def __len__(self):
        return len(self.files)

    def __getitem__(self, index):
        with np.load(self.files[index]) as data:
            a = data["image0"].astype(np.float32) / 255.0
            b = data["image1"].astype(np.float32) / 255.0
            flow = data["flow"].astype(np.float32)
        images = np.concatenate((a, b), axis=2).transpose(2, 0, 1).copy()
        target = flow.transpose(2, 0, 1).copy()
        return torch.from_numpy(images), torch.from_numpy(target)


def train(args):
    torch.manual_seed(args.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")
    train_data = PairDataset(ROOT / "data" / "pairs" / "train")
    val_dir = ROOT / "data" / "pairs" / "val"
    val_data = PairDataset(val_dir) if val_dir.exists() and list(val_dir.glob("*.npz")) else None
    train_loader = DataLoader(train_data, batch_size=args.batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(val_data, batch_size=args.batch_size, shuffle=False, num_workers=0) if val_data else None
    model = MotionNet().to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr)
    loss_fn = nn.SmoothL1Loss()
    run_dir = ROOT / "runs" / datetime.now().strftime("%Y%m%d_%H%M%S")
    run_dir.mkdir(parents=True, exist_ok=True)
    best = float("inf")
    for epoch in range(1, args.epochs + 1):
        model.train()
        losses = []
        for x, y in train_loader:
            x, y = x.to(device), y.to(device)
            optimizer.zero_grad(set_to_none=True)
            prediction = model(x)
            loss = loss_fn(prediction, y)
            loss.backward()
            optimizer.step()
            losses.append(loss.item())
        metrics = {"epoch": epoch, "train_smooth_l1": float(np.mean(losses))}
        if val_loader:
            model.eval()
            epe = []
            with torch.no_grad():
                for x, y in val_loader:
                    epe.append(endpoint_error(model(x.to(device)), y.to(device)).item())
            metrics["val_epe_px"] = float(np.mean(epe))
            score = metrics["val_epe_px"]
        else:
            score = metrics["train_smooth_l1"]
        print(json.dumps(metrics, ensure_ascii=False))
        if score < best:
            best = score
            torch.save({"model": model.state_dict(), "metrics": metrics,
                        "device": str(device), "input": "two RGB frames", "output": "dx,dy pixels"},
                       run_dir / "best.pt")
    print(f"保存先: {run_dir}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("validate-sources", help="ソース台帳の形式を確認")
    commands.add_parser("fetch", help="権利承認済みの直接配布ファイルを取得")
    extract_cmd = commands.add_parser("extract", help="登録データからフレームを抽出")
    extract_cmd.add_argument("--source", required=True)
    extract_cmd.add_argument("--stride", type=int, default=5)
    synthetic_cmd = commands.add_parser("make-synthetic", help="既知変位付きの模擬組織ペアを生成")
    synthetic_cmd.add_argument("--count", type=int, default=100)
    synthetic_cmd.add_argument("--seed", type=int, default=19)
    train_cmd = commands.add_parser("train", help="教師あり画像変位ベースラインを学習")
    train_cmd.add_argument("--epochs", type=int, default=20)
    train_cmd.add_argument("--batch-size", type=int, default=4)
    train_cmd.add_argument("--lr", type=float, default=1e-3)
    train_cmd.add_argument("--seed", type=int, default=7)
    args = parser.parse_args()
    if getattr(args, "stride", 1) < 1:
        parser.error("--stride は1以上です")
    {"validate-sources": validate_all, "fetch": fetch, "extract": extract,
     "make-synthetic": make_synthetic, "train": train}[args.command](args)


if __name__ == "__main__":
    main()
