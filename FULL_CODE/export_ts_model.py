"""
Exports compact, sparse, OOF-temperature-calibrated linear weights for the live TypeScript R5 runtime (`src/lib/r5-model-weights.json`).
Trains STRICTLY on public training labels (`data/feedback_labels_train.csv`, Weeks 1-13) — NEVER reads Weeks 14-26 or unlabeled rows.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from classifier import CHANNELS, ISSUE_CLASSES, R5Classifier, SEVERITY_LEVELS  # noqa: E402
from train_eval import binary_f1, fit_oof_temperature, macro_f1, weighted_f1  # noqa: E402


def build_ts_artifact(
    tr_df: pd.DataFrame,
    tax_df: pd.DataFrame,
    sm_df: pd.DataFrame,
    issue_temp: float,
    oof_stats: dict,
    weight_prune: float = 0.04,
    cnb_prune: float = 0.025,
) -> dict:
    clf = R5Classifier()
    clf.issue_temp = issue_temp
    clf.fit(tr_df, tax_df, sm_df)

    # Prune near-zero weights to keep artifact compact (~200-350 KB) while preserving full accuracy
    vocab_items = sorted(clf.vec.vocab.items(), key=lambda kv: kv[1])
    vocab_tokens = [tok for tok, _ in vocab_items]
    idf_list = [round(float(x), 4) for x in clf.vec.idf.tolist()]
    n_txt = len(vocab_tokens)

    def pack_sparse(W: np.ndarray, threshold: float) -> list[list[list[float]]]:
        rows: list[list[list[float]]] = []
        for f_idx in range(W.shape[0]):
            entries: list[list[float]] = []
            row = W[f_idx]
            for c_idx in range(W.shape[1]):
                val = float(row[c_idx])
                if abs(val) >= threshold:
                    entries.append([c_idx, round(val, 4)])
            rows.append(entries)
        return rows

    artifact = {
        "model_version": "rivet-r5-ts-linear-v2",
        "trained_on": "data/feedback_labels_train.csv (Weeks 1-13 only)",
        "n_train": int(len(tr_df)),
        "issue_classes": list(ISSUE_CLASSES),
        "severity_levels": list(SEVERITY_LEVELS),
        "channels": list(CHANNELS),
        "meta_cols": list(clf.vec.meta_cols),
        "cnb_blend": float(clf.cnb_blend),
        "issue_temp": float(issue_temp),
        "act_threshold": float(clf.act_threshold),
        "calibration": oof_stats,
        "vocab": vocab_tokens,
        "idf": idf_list,
        "n_text_features": n_txt,
        # Issue linear + CNB
        "W_issue": pack_sparse(clf.W_issue, weight_prune),
        "b_issue": [round(float(x), 4) for x in clf.b_issue.tolist()],
        "W_cnb": pack_sparse(clf.cnb.weights, cnb_prune),
        # Severity (features: X_txt (n_txt), meta*0.55 (n_meta), p_issue (33), floor_feats (4))
        "W_sev": pack_sparse(clf.W_sev, weight_prune),
        "b_sev": [round(float(x), 4) for x in clf.b_sev.tolist()],
        # Actionability (features: X_txt (n_txt), meta*0.55 (n_meta), p_issue (33), routable (1))
        "W_act": pack_sparse(clf.W_act, weight_prune),
        "b_act": [round(float(x), 4) for x in clf.b_act.tolist()],
    }
    return artifact


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data")
    ap.add_argument("--out", default="src/lib/r5-model-weights.json")
    ap.add_argument("--max-week", type=int, default=13, help="Optional cutoff week for Dev-Val simulation (default 13)")
    args = ap.parse_args()

    data_dir = Path(args.data)
    fb = pd.read_csv(data_dir / "feedback.csv", dtype=str, keep_default_na=False)
    tr = pd.read_csv(data_dir / "feedback_labels_train.csv", dtype=str, keep_default_na=False)
    tax = pd.read_csv(data_dir / "issue_taxonomy.csv", dtype=str, keep_default_na=False).set_index("issue_type_id")
    sm = pd.read_csv(data_dir / "store_master.csv", dtype=str, keep_default_na=False)
    wc = pd.read_csv(data_dir / "week_calendar.csv", dtype=str, keep_default_na=False)

    max_end = wc.loc[wc["week_index"] == str(args.max_week), "week_end"].iloc[0]
    df = tr.merge(fb, on="feedback_id", how="left")
    df["actionable"] = df["actionable"].astype(int)
    df = df[df["created_at"].str.slice(0, 10) <= max_end].reset_index(drop=True)

    # Fit OOF temperature strictly via 5-fold text-grouped CV on df
    from preprocess import normalize_for_nlp

    df["_norm"] = [normalize_for_nlp(t, c)[0] for t, c in zip(df["text"], df["channel"])]
    groups = df.groupby("_norm").agg(issue=("issue_type_id", "first")).reset_index()
    rng = np.random.default_rng(42)
    group_fold: dict[str, int] = {}
    for _, cls_groups in groups.groupby("issue", sort=True):
        norms = cls_groups["_norm"].tolist()
        perm = rng.permutation(len(norms))
        for k, idx in enumerate(perm):
            group_fold[norms[idx]] = k % 5
    fold_ids = df["_norm"].map(group_fold).to_numpy()
    oof_probs = np.zeros((len(df), len(ISSUE_CLASSES)), dtype=np.float64)
    oof_issue = np.empty(len(df), dtype=object)
    oof_sev = np.empty(len(df), dtype=object)
    oof_act = np.zeros(len(df), dtype=int)
    for f in range(5):
        tr_f = df.loc[fold_ids != f].reset_index(drop=True)
        va_f = df.loc[fold_ids == f].reset_index(drop=True)
        c = R5Classifier().fit(tr_f, tax, sm)
        pred, probs = c.predict_df_with_probs(va_f, sm)
        mask = fold_ids == f
        oof_probs[mask] = probs
        oof_issue[mask] = pred["issue_type_id"].to_numpy()
        oof_sev[mask] = pred["severity"].to_numpy()
        oof_act[mask] = pred["actionable"].to_numpy()

    idx_map = {c: i for i, c in enumerate(ISSUE_CLASSES)}
    y_idx = np.array([idx_map[c] for c in df["issue_type_id"]], dtype=np.int64)
    best_t, raw_ece, cal_ece, raw_brier, cal_brier = fit_oof_temperature(oof_probs, y_idx)

    oof_stats = {
        "method": "5-fold text-grouped OOF temperature scaling",
        "oof_temperature": best_t,
        "oof_ece_raw": raw_ece,
        "oof_ece_calibrated": cal_ece,
        "oof_brier_raw": raw_brier,
        "oof_brier_calibrated": cal_brier,
        "oof_macro_f1": round(macro_f1(df["issue_type_id"].to_numpy(), oof_issue), 4),
        "oof_severity_weighted_f1": round(weighted_f1(df["severity"].to_numpy(), oof_sev), 4),
        "oof_actionable_f1": round(binary_f1(df["actionable"].to_numpy(dtype=int), oof_act), 4),
    }

    artifact = build_ts_artifact(df, tax, sm, issue_temp=best_t, oof_stats=oof_stats)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw_json = json.dumps(artifact, separators=(",", ":"))
    out_path.write_text(raw_json, encoding="utf-8")
    print(f"Wrote {out_path} ({len(raw_json) / 1024:.1f} KB), OOF stats: {json.dumps(oof_stats)}")


if __name__ == "__main__":
    main()
