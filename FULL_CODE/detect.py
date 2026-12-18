#!/usr/bin/env python3
"""
R5 Voice-of-Store Engine — Independent Causal CLI & Submission Generator.

Re-run interface (official):
    python FULL_CODE/detect.py --feedback {feedback} --as-of {asof} --out {out}

Full submission interface:
    python FULL_CODE/detect.py --feedback data/feedback.csv --write-submission --out-dir submission
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
REPO_DATA_DIR = HERE.parent / "data"
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from classifier import R5Classifier  # noqa: E402
from detector import FLAG_COLS, compute_causal_weekly_flags, monday_of_series  # noqa: E402


def resolve_ref_file(fb_dir: Path, name: str) -> Path:
    """Prefer data files co-located with --feedback (preserving disguised/shifted runs), falling back to repo data/."""
    local = fb_dir / name
    if local.exists():
        return local
    fallback = REPO_DATA_DIR / name
    if fallback.exists():
        return fallback
    raise FileNotFoundError(f"Expected reference data file next to --feedback ({local}) or under {REPO_DATA_DIR}")


def run_as_of_week(
    fb_all: pd.DataFrame,
    tr_all: pd.DataFrame,
    tax: pd.DataFrame,
    sm: pd.DataFrame,
    weeks: list[str],
    as_of_date: str,
) -> tuple[pd.DataFrame, str, int]:
    """
    Executes strict causal week detection using ONLY feedback & training labels created <= week_end(as_of_date).
    Shared identically by `--as-of` mode and `--write-submission` so submitted flags match `detector_cmd.txt` week-by-week.
    """
    ts_arg = pd.Timestamp(as_of_date)
    monday = (ts_arg - pd.Timedelta(days=ts_arg.weekday())).normalize()
    cutoff = monday + pd.Timedelta(days=7)  # strictly before next Monday 00:00:00
    created_dt = pd.to_datetime(fb_all["created_at"])
    fb = fb_all[created_dt < cutoff].copy()
    target_week = monday.strftime("%Y-%m-%d")

    tr_train = tr_all.merge(fb, on="feedback_id", how="inner")
    if tr_train.empty:
        return pd.DataFrame(columns=FLAG_COLS), target_week, len(fb)

    clf = R5Classifier().fit(tr_train, tax, sm)
    pred_meta = clf.predict_df(fb, sm)
    enriched = fb[["feedback_id", "created_at", "store_id", "channel"]].copy().reset_index(drop=True)
    enriched["issue_type_id"] = pred_meta["issue_type_id"].values
    enriched["confidence"] = pred_meta["confidence"].values
    enriched["inferred_store_id"] = pred_meta["inferred_store_id"].values

    all_w = sorted(set(weeks) | set(monday_of_series(enriched["created_at"]).unique()))
    causal_w = [w for w in all_w if w <= target_week]
    flags_df = compute_causal_weekly_flags(enriched, sm, tax, target_weeks=[target_week], all_weeks=causal_w)
    return flags_df, target_week, len(fb)


def main() -> None:
    ap = argparse.ArgumentParser(description="R5 Causal Voice-of-Store Classifier & Weekly Detector")
    ap.add_argument("--feedback", required=True, help="Path to feedback.csv")
    ap.add_argument("--as-of", dest="as_of", default=None, help="YYYY-MM-DD; any date in target week to flag")
    ap.add_argument("--out", default=None, help="Output flags CSV path (required in --as-of mode)")
    ap.add_argument("--write-submission", action="store_true", help="Write full R5_predictions.csv, R5_emerging_flags.csv, detector_cmd.txt")
    ap.add_argument("--out-dir", default="submission", help="Submission output directory when --write-submission is set")
    args = ap.parse_args()

    fb_path = Path(args.feedback).resolve()
    data_dir = fb_path.parent
    fb = pd.read_csv(fb_path, dtype=str, keep_default_na=False)
    tax = pd.read_csv(resolve_ref_file(data_dir, "issue_taxonomy.csv"), dtype=str, keep_default_na=False).set_index("issue_type_id")
    sm = pd.read_csv(resolve_ref_file(data_dir, "store_master.csv"), dtype=str, keep_default_na=False)
    tr = pd.read_csv(resolve_ref_file(data_dir, "feedback_labels_train.csv"), dtype=str, keep_default_na=False)
    wc_local = (data_dir / "week_calendar.csv").exists()
    wc_path = resolve_ref_file(data_dir, "week_calendar.csv")
    wc = pd.read_csv(wc_path, dtype=str, keep_default_na=False)
    fb_weeks = set(monday_of_series(fb["created_at"]).unique())
    raw_cal_weeks = sorted(wc["week_start"].astype(str).str.strip().tolist())
    # If week_calendar.csv came from repo data/ fallback while --feedback uses shifted/disguised dates, derive weeks from feedback timestamps.
    if wc_local or (fb_weeks and set(raw_cal_weeks) & fb_weeks):
        weeks = raw_cal_weeks
    else:
        weeks = sorted(fb_weeks)

    if args.as_of:
        flags_df, target_week, n_fb = run_as_of_week(fb, tr, tax, sm, weeks, args.as_of)
        out_path = Path(args.out or "R5_emerging_flags_asof.csv")
        out_path.parent.mkdir(parents=True, exist_ok=True)
        flags_df.to_csv(out_path, index=False, lineterminator="\n")
        print(f"as-of {target_week}: wrote {out_path} ({len(flags_df)} flags, {n_fb} feedback rows <= cutoff)")
        return

    # Full submission run:
    # 1) Record-level classification across all feedback rows using public training labels (Weeks 1-13)
    tr_full = tr.merge(fb, on="feedback_id", how="inner")
    max_train_date = pd.to_datetime(tr_full["created_at"]).max()
    clf_full = R5Classifier().fit(tr_full, tax, sm)
    pred_meta = clf_full.predict_df(fb, sm)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    pred_out = pred_meta[["feedback_id", "issue_type_id", "severity", "actionable"]]
    pred_out.to_csv(out_dir / "R5_predictions.csv", index=False, lineterminator="\n")

    # 2) Weekly emerging flags computed strictly via identical causal logic to `--as-of`:
    #    - For weeks whose cutoff <= max training label date, run `run_as_of_week` per week (so only labels <= cutoff are used).
    #    - For subsequent weeks (e.g. Weeks 14-26), all training labels are already <= cutoff so `clf_full` is identical to `--as-of`.
    weekly_flag_frames: list[pd.DataFrame] = []
    post_train_weeks: list[str] = []
    for w in weeks[1:]:
        w_cutoff = pd.Timestamp(w) + pd.Timedelta(days=7)
        if w_cutoff <= max_train_date:
            w_df, _, _ = run_as_of_week(fb, tr, tax, sm, weeks, w)
            if not w_df.empty:
                weekly_flag_frames.append(w_df)
        else:
            post_train_weeks.append(w)

    if post_train_weeks:
        enriched = fb[["feedback_id", "created_at", "store_id", "channel"]].copy().reset_index(drop=True)
        enriched["issue_type_id"] = pred_meta["issue_type_id"].values
        enriched["confidence"] = pred_meta["confidence"].values
        enriched["inferred_store_id"] = pred_meta["inferred_store_id"].values
        post_df = compute_causal_weekly_flags(enriched, sm, tax, target_weeks=post_train_weeks, all_weeks=weeks)
        if not post_df.empty:
            weekly_flag_frames.append(post_df)

    flags_df = (
        pd.concat(weekly_flag_frames, ignore_index=True)
        if weekly_flag_frames
        else pd.DataFrame(columns=FLAG_COLS)
    )
    flags_df.to_csv(out_dir / "R5_emerging_flags.csv", index=False, lineterminator="\n")

    (out_dir / "detector_cmd.txt").write_bytes(
        b"python FULL_CODE/detect.py --feedback {feedback} --as-of {asof} --out {out}\n"
    )
    print(
        f"wrote {out_dir / 'R5_predictions.csv'} ({len(pred_out)} rows), "
        f"{out_dir / 'R5_emerging_flags.csv'} ({len(flags_df)} flags), "
        f"and {out_dir / 'detector_cmd.txt'}"
    )


if __name__ == "__main__":
    main()
