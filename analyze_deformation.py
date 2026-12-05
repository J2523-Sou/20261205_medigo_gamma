import json
import math
import os
import sys

import cv2
import numpy as np


def read_frame(cap, frame_index):
    cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, int(frame_index)))
    ok, frame = cap.read()
    if not ok:
        raise RuntimeError(f"Could not read video frame {frame_index}.")
    return frame


def main():
    if len(sys.argv) != 4:
        raise RuntimeError("Expected input video, output directory, and settings JSON.")

    video_path, output_dir, settings_json = sys.argv[1:]
    settings = json.loads(settings_json)
    trim = settings["trim"]
    roi = settings["roi"]
    mm_per_px = float(settings["mm_per_px"])
    threshold_mm = float(settings.get("threshold_mm", 0.5))
    color_max_mm = float(settings.get("color_max_mm", 2.0))
    analysis_fps = float(settings.get("analysis_fps", 10.0))
    baseline_seconds = float(settings.get("baseline_seconds", 1.0))
    recovery_seconds = float(settings.get("recovery_seconds", 2.0))

    if not 0 < mm_per_px <= 10:
        raise RuntimeError("mm_per_px must be between 0 and 10.")
    if not 0 < analysis_fps <= 30 or not 0 < color_max_mm <= 100:
        raise RuntimeError("Invalid deformation analysis settings.")

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError("Could not open the uploaded video.")
    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS))
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if fps <= 0 or frame_count <= 0 or width <= 0 or height <= 0:
            raise RuntimeError("Video metadata is incomplete.")

        duration = frame_count / fps
        start = float(trim["start_s"])
        end = float(trim["end_s"])
        if start < 0 or end <= start or end > duration + 0.05:
            raise RuntimeError("Trim markers do not fit inside the video.")

        x0 = max(0, min(width - 1, int(float(roi["x"]) * width)))
        y0 = max(0, min(height - 1, int(float(roi["y"]) * height)))
        x1 = max(x0 + 1, min(width, int((float(roi["x"]) + float(roi["w"])) * width)))
        y1 = max(y0 + 1, min(height, int((float(roi["y"]) + float(roi["h"])) * height)))
        source_roi_width = x1 - x0
        source_roi_height = y1 - y0
        processing_scale = min(1.0, 640.0 / max(source_roi_width, source_roi_height))
        proc_width = max(16, int(round(source_roi_width * processing_scale)))
        proc_height = max(16, int(round(source_roi_height * processing_scale)))
        proc_mm_per_px = mm_per_px / processing_scale

        baseline_time = max(0.0, start - baseline_seconds)
        baseline_frame = read_frame(cap, round(baseline_time * fps))
        baseline_roi = baseline_frame[y0:y1, x0:x1]
        baseline_small = cv2.resize(baseline_roi, (proc_width, proc_height), interpolation=cv2.INTER_AREA)
        baseline_gray = cv2.cvtColor(baseline_small, cv2.COLOR_BGR2GRAY)

        sample_step = max(1, int(round(fps / analysis_fps)))
        analysis_end = min(duration, end + recovery_seconds)
        first_index = max(0, int(math.floor(start * fps)))
        last_index = min(frame_count - 1, int(math.ceil(analysis_end * fps)))
        rows = []
        peak_row = None
        peak_magnitude = None
        final_row = None
        cumulative_mm_seconds = 0.0
        previous_task_time = start

        for frame_index in range(first_index, last_index + 1, sample_step):
            frame = read_frame(cap, frame_index)
            source_time = frame_index / fps
            frame_roi = frame[y0:y1, x0:x1]
            frame_small = cv2.resize(frame_roi, (proc_width, proc_height), interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(frame_small, cv2.COLOR_BGR2GRAY)
            flow = cv2.calcOpticalFlowFarneback(
                baseline_gray, gray, None,
                pyr_scale=0.5, levels=3, winsize=21,
                iterations=3, poly_n=5, poly_sigma=1.2, flags=0,
            )
            magnitude = cv2.magnitude(flow[:, :, 0], flow[:, :, 1]) * proc_mm_per_px
            p99 = float(np.percentile(magnitude, 99))
            mean_mm = float(np.mean(magnitude))
            affected_area = float(np.count_nonzero(magnitude >= threshold_mm) * proc_mm_per_px * proc_mm_per_px)
            row = {
                "source_time_s": round(source_time, 3),
                "time_from_stitch_start_s": round(max(0.0, source_time - start), 3),
                "p99_displacement_mm": round(p99, 4),
                "mean_displacement_mm": round(mean_mm, 4),
                "area_over_threshold_mm2": round(affected_area, 4),
            }
            rows.append(row)
            if source_time <= end + 1e-6:
                delta = max(0.0, source_time - previous_task_time)
                cumulative_mm_seconds += mean_mm * delta
                previous_task_time = source_time
                if peak_row is None or p99 > peak_row["p99_displacement_mm"]:
                    peak_row = row
                    peak_magnitude = magnitude.copy()
            if source_time >= end:
                final_row = row

        if not rows or peak_row is None:
            raise RuntimeError("No frames were analyzed in the stitch interval.")

        os.makedirs(output_dir, exist_ok=True)
        peak_frame = read_frame(cap, round(float(peak_row["source_time_s"]) * fps))
        peak_roi = peak_frame[y0:y1, x0:x1]
        heatmap_values = np.clip(peak_magnitude / color_max_mm * 255.0, 0, 255).astype(np.uint8)
        heatmap = cv2.applyColorMap(heatmap_values, cv2.COLORMAP_JET)
        overlay = cv2.addWeighted(peak_roi, 0.55, heatmap, 0.45, 0)
        cv2.imwrite(os.path.join(output_dir, "heatmap_peak.jpg"), overlay, [cv2.IMWRITE_JPEG_QUALITY, 90])
        cv2.imwrite(os.path.join(output_dir, "baseline_roi.jpg"), baseline_roi, [cv2.IMWRITE_JPEG_QUALITY, 90])

        result = {
            "method": "farneback_optical_flow",
            "unit": "mm",
            "video_fps": fps,
            "analysis_fps": fps / sample_step,
            "roi_px": {"x": x0, "y": y0, "w": source_roi_width, "h": source_roi_height},
            "mm_per_px": mm_per_px,
            "baseline_source_time_s": round(baseline_time, 3),
            "threshold_mm": threshold_mm,
            "color_max_mm": color_max_mm,
            "metrics": {
                "peak_p99_displacement_mm": peak_row["p99_displacement_mm"],
                "peak_area_over_threshold_mm2": peak_row["area_over_threshold_mm2"],
                "cumulative_mean_displacement_mm_s": round(cumulative_mm_seconds, 4),
                "end_residual_p99_displacement_mm": final_row["p99_displacement_mm"] if final_row else rows[-1]["p99_displacement_mm"],
                "peak_source_time_s": peak_row["source_time_s"],
            },
            "timeseries": rows,
        }
        with open(os.path.join(output_dir, "deformation.json"), "w", encoding="utf-8") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
        print(json.dumps(result, ensure_ascii=False))
    finally:
        cap.release()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
