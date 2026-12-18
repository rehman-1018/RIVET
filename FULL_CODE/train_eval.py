"""5-fold stratified grouped cross-validation on public training labels (weeks 1-13)."""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from classifier import ISSUE_CLASSES, R5Classifier  # noqa: E402
from preprocess import normalize_for_nlp  # noqa: E402


def f1_per_class(y_true: np.ndarray, y_pred: np.ndarray, labels: list[str]) -> dict[str, float]:
    out: dict[str, float] = {}
    for c in labels:
        tp = int(np.sum((y_true == c) & (y_pred == c)))
        fp = int(np.sum((y_true != c) & (y_pred == c)))
        fn = int(np.sum((y_true == c) & (y_pred != c)))
        out[c] = (2 * tp / (2 * tp + fp + fn)) if (2 * tp + fp + fn) > 0 else 0.0
    return out


def macro_f1(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    labels = sorted(set(y_true.tolist()))
    f = f1_per_class(y_true, y_pred, labels)
    return float(np.mean([f[c] for c in labels]))


def weighted_f1(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    labels = sorted(set(y_true.tolist()))
    f = f1_per_class(y_true, y_pred, labels)
    w = np.array([np.sum(y_true == c) for c in labels], float)
    return float(np.sum(w * np.array([f[c] for c in labels])) / w.sum())


def binary_f1(y_true: np.ndarray, y_pred: np.ndarray) -> float:
    tp = int(np.sum((y_true == 1) & (y_pred == 1)))
    fp = int(np.sum((y_true == 0) & (y_pred == 1)))
    fn = int(np.sum((y_true == 1) & (y_pred == 0)))
    return 2 * tp / (2 * tp + fp + fn) if (2 * tp + fp + fn) else 0.0


def compute_ece(probs: np.ndarray, y_idx: np.ndarray, n_bins: int = 10) -> tuple[float, float]:
    """Expected Calibration Error (ECE) and multiclass Brier score on held-out OOF probabilities."""
    conf = np.max(probs, axis=1)
    pred = np.argmax(probs, axis=1)
    acc = (pred == y_idx).astype(np.float64)
    ece = 0.0
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    n = max(len(y_idx), 1)
    for b in range(n_bins):
        lo, hi = bins[b], bins[b + 1]
        in_bin = (conf >= lo) & (conf <= hi if b == n_bins - 1 else conf < hi)
        if np.any(in_bin):
            ece += (float(np.sum(in_bin)) / n) * abs(float(np.mean(acc[in_bin])) - float(np.mean(conf[in_bin])))
    one_hot = np.zeros_like(probs, dtype=np.float64)
    one_hot[np.arange(len(y_idx)), y_idx] = 1.0
    brier = float(np.mean(np.sum((probs - one_hot) ** 2, axis=1)))
    return float(ece), float(brier)


def fit_oof_temperature(oof_probs: np.ndarray, y_idx: np.ndarray) -> tuple[float, float, float, float, float]:
    """Grid-searches T > 0 on OOF log-probabilities to minimize held-out NLL (honest post-hoc calibration)."""
    eps = 1e-7
    log_p = np.log(np.clip(oof_probs, eps, 1.0))
    raw_ece, raw_brier = compute_ece(oof_probs, y_idx)
    best_t = 1.0
    best_nll = float("inf")
    for t in np.linspace(0.25, 2.20, 79):
        scaled = log_p / float(t)
        scaled -= np.max(scaled, axis=1, keepdims=True)
        e = np.exp(scaled)
        p_t = e / np.sum(e, axis=1, keepdims=True)
        nll = float(-np.mean(np.log(np.clip(p_t[np.arange(len(y_idx)), y_idx], eps, 1.0))))
        if nll < best_nll:
            best_nll = nll
            best_t = float(t)
    scaled = log_p / best_t
    scaled -= np.max(scaled, axis=1, keepdims=True)
    e = np.exp(scaled)
    cal_probs = e / np.sum(e, axis=1, keepdims=True)
    cal_ece, cal_brier = compute_ece(cal_probs, y_idx)
    return round(best_t, 4), round(raw_ece, 4), round(cal_ece, 4), round(raw_brier, 4), round(cal_brier, 4)


def run_cv(data_dir: Path, folds: int = 5, seed: int = 42) -> dict:
    t0 = time.perf_counter()
    fb = pd.read_csv(data_dir / "feedback.csv", dtype=str, keep_default_na=False)
    tr = pd.read_csv(data_dir / "feedback_labels_train.csv", dtype=str, keep_default_na=False)
    tax = pd.read_csv(data_dir / "issue_taxonomy.csv", dtype=str, keep_default_na=False).set_index("issue_type_id")
    sm = pd.read_csv(data_dir / "store_master.csv", dtype=str, keep_default_na=False)

    df = tr.merge(fb, on="feedback_id", how="left")
    df["actionable"] = df["actionable"].astype(int)

    # Grouped stratified fold split so identical normalized texts never leak across train/val folds
    df["_norm"] = [normalize_for_nlp(t, c)[0] for t, c in zip(df["text"], df["channel"])]
    groups = df.groupby("_norm").agg(issue=("issue_type_id", "first"), idxs=("feedback_id", list)).reset_index()

    rng = np.random.default_rng(seed)
    group_fold: dict[str, int] = {}
    for _, cls_groups in groups.groupby("issue", sort=True):
        norms = cls_groups["_norm"].tolist()
        perm = rng.permutation(len(norms))
        for k, idx in enumerate(perm):
            group_fold[norms[idx]] = k % folds

    fold_ids = df["_norm"].map(group_fold).to_numpy()

    oof_issue = np.empty(len(df), dtype=object)
    oof_sev = np.empty(len(df), dtype=object)
    oof_act = np.zeros(len(df), dtype=int)
    oof_probs = np.zeros((len(df), len(ISSUE_CLASSES)), dtype=np.float64)

    for f in range(folds):
        tr_df = df.loc[fold_ids != f].reset_index(drop=True)
        va_df = df.loc[fold_ids == f].reset_index(drop=True)
        clf = R5Classifier().fit(tr_df, tax, sm)
        pred, probs = clf.predict_df_with_probs(va_df, sm)
        mask = fold_ids == f
        oof_issue[mask] = pred["issue_type_id"].to_numpy()
        oof_sev[mask] = pred["severity"].to_numpy()
        oof_act[mask] = pred["actionable"].to_numpy()
        oof_probs[mask] = probs

    yt_i = df["issue_type_id"].to_numpy()
    yt_s = df["severity"].to_numpy()
    yt_a = df["actionable"].to_numpy(dtype=int)
    issue_idx = {c: i for i, c in enumerate(ISSUE_CLASSES)}
    y_idx = np.array([issue_idx[c] for c in yt_i], dtype=np.int64)
    best_temp, raw_ece, cal_ece, raw_brier, cal_brier = fit_oof_temperature(oof_probs, y_idx)

    # Causal temporal Dev-Train (Weeks 1-9) -> Dev-Val (Weeks 10-13) split
    wc = pd.read_csv(data_dir / "week_calendar.csv", dtype=str, keep_default_na=False)
    w9_end = wc.loc[wc["week_index"] == "9", "week_end"].iloc[0]
    created_date = df["created_at"].astype(str).str.slice(0, 10)
    dev_tr = df[created_date <= w9_end].reset_index(drop=True)
    dev_va = df[created_date > w9_end].reset_index(drop=True)
    temp_clf = R5Classifier().fit(dev_tr, tax, sm)
    temp_pred = temp_clf.predict_df(dev_va, sm)
    t_m_f1 = macro_f1(dev_va["issue_type_id"].to_numpy(), temp_pred["issue_type_id"].to_numpy())
    t_w_f1 = weighted_f1(dev_va["severity"].to_numpy(), temp_pred["severity"].to_numpy())
    t_a_f1 = binary_f1(dev_va["actionable"].to_numpy(dtype=int), temp_pred["actionable"].to_numpy(dtype=int))
    t_cls = 0.5 * t_m_f1 + 0.25 * t_w_f1 + 0.25 * t_a_f1
    t_acc = float(np.mean(dev_va["issue_type_id"].to_numpy() == temp_pred["issue_type_id"].to_numpy()))

    m_f1 = macro_f1(yt_i, oof_issue)
    w_f1 = weighted_f1(yt_s, oof_sev)
    a_f1 = binary_f1(yt_a, oof_act)
    cls_score = 0.5 * m_f1 + 0.25 * w_f1 + 0.25 * a_f1
    cv_acc = float(np.mean(yt_i == oof_issue))

    per_class = f1_per_class(yt_i, oof_issue, ISSUE_CLASSES)
    esc = oof_act == 1
    esc_prec = float(np.mean(yt_a[esc] == 1)) if np.any(esc) else 0.0
    esc_hi = esc & np.isin(oof_sev, ["high", "critical"])
    esc_hi_prec = float(np.mean(yt_a[esc_hi] == 1)) if np.any(esc_hi) else 0.0

    elapsed = round(time.perf_counter() - t0, 2)
    return {
        "folds": folds,
        "n_train_cv": len(df),
        "distinct_normalized_texts": len(groups),
        "elapsed_sec": elapsed,
        "issue_type_accuracy": round(cv_acc, 4),
        "issue_type_macro_f1": round(m_f1, 4),
        "severity_weighted_f1": round(w_f1, 4),
        "actionable_f1": round(a_f1, 4),
        "classification_score": round(cls_score, 4),
        "oof_temperature": best_temp,
        "oof_ece_raw": raw_ece,
        "oof_ece_calibrated": cal_ece,
        "oof_brier_raw": raw_brier,
        "oof_brier_calibrated": cal_brier,
        "temporal_dev_split": {
            "train_weeks": "1-9",
            "val_weeks": "10-13",
            "n_dev_train": len(dev_tr),
            "n_dev_val": len(dev_va),
            "issue_type_accuracy": round(t_acc, 4),
            "issue_type_macro_f1": round(t_m_f1, 4),
            "severity_weighted_f1": round(t_w_f1, 4),
            "actionable_f1": round(t_a_f1, 4),
            "classification_score": round(t_cls, 4),
        },
        "escalated_records": int(np.sum(esc)),
        "escalated_truly_actionable": round(esc_prec, 4),
        "escalated_hi_crit_truly_actionable": round(esc_hi_prec, 4),
        "lowest_8_classes": sorted(((k, round(v, 3)) for k, v in per_class.items()), key=lambda x: x[1])[:8],
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    args = ap.parse_args()
    res = run_cv(Path(args.data))
    print(json.dumps(res, indent=2))
