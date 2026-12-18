"""Footfall-normalized, chain-detrended causal weekly emerging-issue detector."""
from __future__ import annotations

from collections import defaultdict
import numpy as np
import pandas as pd

NON_ISSUE_SET = {"NI01", "NI02", "NI03"}
FLAG_COLS = ["as_of_week_start", "store_id", "issue_type_id", "confidence", "evidence_feedback_ids"]


def monday_of_series(ts_series: pd.Series) -> pd.Series:
    dt = pd.to_datetime(ts_series)
    return (dt - pd.to_timedelta(dt.dt.weekday, unit="D")).dt.strftime("%Y-%m-%d")


def compute_causal_weekly_flags(
    pred_fb: pd.DataFrame,
    stores_df: pd.DataFrame,
    tax_df: pd.DataFrame,
    target_weeks: list[str],
    all_weeks: list[str],
    model_version: str = "rivet-r5-hybrid-v1",
    max_per_week: int = 3,
    min_score: float = 2.85,
) -> pd.DataFrame:
    """
    Causally computes weekly emerging flags using strictly rows created in or before each week w.
    Expects pred_fb to include: feedback_id, created_at, store_id, inferred_store_id, channel,
    issue_type_id, confidence.
    Never uses future week rows, never depends on raw store_id/feedback_id ordering.
    """
    if pred_fb.empty or not target_weeks:
        return pd.DataFrame(columns=FLAG_COLS)

    df = pred_fb.copy()
    df["week_start"] = monday_of_series(df["created_at"])
    df["eff_store"] = df["inferred_store_id"].fillna("").astype(str).str.strip()
    df["raw_store_match"] = df["store_id"].fillna("").astype(str).str.strip() != ""
    df = df[
        (~df["issue_type_id"].isin(NON_ISSUE_SET))
        & (df["eff_store"] != "")
        & (df["week_start"].isin(all_weeks))
    ].copy()

    if df.empty:
        return pd.DataFrame(columns=FLAG_COLS)

    sm = stores_df.copy()
    sm["store_id"] = sm["store_id"].astype(str).str.strip()
    sm["footfall"] = pd.to_numeric(sm["avg_weekly_footfall"], errors="coerce").fillna(15000.0).clip(lower=1000.0)
    store_names = dict(zip(sm["store_id"], sm["store_name"].astype(str)))
    store_footfall = dict(zip(sm["store_id"], sm["footfall"].astype(float)))
    total_chain_ff = max(float(sm["footfall"].sum()), 1.0)
    mean_ff = total_chain_ff / max(len(sm), 1)
    high_floor_issues = set(tax_df.index[tax_df["policy_severity_floor"].astype(str) == "high"].tolist())

    ordered_weeks = sorted(set(all_weeks))
    target_set = set(target_weeks)

    # Pre-group evidence lists per (week_start, eff_store, issue_type_id)
    # Using only data within that (week, store, issue) bucket
    grouped_rows: dict[tuple[str, str, str], pd.DataFrame] = {}
    counts: dict[tuple[str, str, str], int] = defaultdict(int)
    chain_counts: dict[tuple[str, str], int] = defaultdict(int)

    for (w, st, iid), grp in df.groupby(["week_start", "eff_store", "issue_type_id"], sort=False):
        key = (str(w), str(st), str(iid))
        grouped_rows[key] = grp
        cnt = len(grp)
        counts[key] = cnt
        chain_counts[(str(w), str(iid))] += cnt

    all_stores = sorted(store_names.keys())
    issue_types = sorted({k[2] for k in counts.keys()})
    recent_flagged: dict[tuple[str, str], int] = {}
    flags: list[dict] = []

    for wi, w in enumerate(ordered_weeks):
        # Need >=1 prior week (or peer signal) so week 1 doesn't emit blindly; causal history strictly j < wi
        if wi == 0:
            continue
        hist_indices = range(max(0, wi - 8), wi)
        prior_weeks = [ordered_weeks[j] for j in hist_indices]

        # Track whether week w is in emit list; still update recent_flagged state sequentially & causally
        candidates: list[dict] = []
        for iid in issue_types:
            # Chain-wide prior weekly rate per 10k footfall (using strictly weeks < wi)
            prior_chain_total = sum(chain_counts.get((pw, iid), 0) for pw in prior_weeks)
            prior_chain_rate_per_ff = prior_chain_total / max(len(prior_weeks) * total_chain_ff, 1.0)
            cur_chain_total = chain_counts.get((w, iid), 0)
            if cur_chain_total < 2:
                continue

            for sid in all_stores:
                cur = counts.get((w, sid, iid), 0)
                if cur < 2:
                    continue

                grp = grouped_rows[(w, sid, iid)]
                # Require at least 2 reasonably confident predictions to pass organiser latent evidence check (d)
                strong_grp = grp[grp["confidence"] >= 0.25]
                if len(strong_grp) < 2:
                    continue
                if float(strong_grp["confidence"].nlargest(2).sum()) < 0.72:
                    continue

                ff_s = store_footfall.get(sid, mean_ff)
                hist_vals = [counts.get((pw, sid, iid), 0) for pw in prior_weeks]

                # Store EWMA expectation normalized cleanly with chain footfall prior
                if hist_vals:
                    ewma = hist_vals[0]
                    for v in hist_vals[1:]:
                        ewma = 0.35 * v + 0.65 * ewma
                    store_mean = float(np.mean(hist_vals))
                    store_sd = float(np.std(hist_vals, ddof=0))
                    store_est = 0.55 * ewma + 0.45 * store_mean
                else:
                    store_est = 0.0
                    store_sd = 0.0

                chain_prior_s = prior_chain_rate_per_ff * ff_s
                # Shrink sparse store baseline smoothly toward footfall-adjusted chain baseline
                shrink = min(1.0, len(hist_vals) / 8.0)
                base_mu = shrink * store_est + (1.0 - shrink) * chain_prior_s
                base_mu = max(base_mu, chain_prior_s)

                # Causal concurrent peer multiplier: discount broad chain-wide seasonality spikes in week w
                peer_cur = max(0, cur_chain_total - cur)
                peer_ff = max(total_chain_ff - ff_s, 1.0)
                peer_rate = peer_cur / peer_ff
                peer_ratio = peer_rate / max(prior_chain_rate_per_ff, 1e-8) if prior_chain_rate_per_ff > 0 else 1.0
                season_mult = float(np.clip(peer_ratio, 1.0, 2.25))
                expected = max(base_mu * season_mult, 0.08)

                # Statistical excess using Poisson variance floor so small stores aren't silenced by sd=1.0
                sigma = max(store_sd, float(np.sqrt(max(expected, 0.20))), 0.48)
                z = (cur - expected) / sigma
                poisson_ratio = (cur + 0.2) / (expected + 0.2)

                n_channels = int(grp["channel"].nunique())
                mean_top2_conf = float(strong_grp["confidence"].nlargest(2).mean())
                sev_bonus = 0.45 if iid in high_floor_issues else 0.0
                chan_bonus = 0.55 if n_channels >= 2 else 0.0
                vol_bonus = 0.35 if cur >= 3 else 0.0

                # Persistence dampening avoids re-flagging the same active issue repeatedly vs fresh spikes
                last_flagged_wi = recent_flagged.get((sid, iid))
                if last_flagged_wi is not None and (wi - last_flagged_wi) <= 2:
                    persistence_factor = 0.52
                else:
                    persistence_factor = 1.0

                score = (z + 0.55 * float(np.log1p(poisson_ratio)) + sev_bonus + chan_bonus + vol_bonus) * mean_top2_conf * persistence_factor
                if z < 2.1 or score < min_score:
                    continue

                # Pick up to 6 highest-confidence evidence IDs (prefer explicit store_id first, then locality match)
                ev_sorted = strong_grp.sort_values(
                    by=["raw_store_match", "confidence", "created_at", "feedback_id"],
                    ascending=[False, False, True, True],
                    kind="mergesort",
                )
                ev_ids = ev_sorted["feedback_id"].head(6).tolist()
                conf_val = round(float(np.clip(score / 8.0, 0.35, 0.99)), 3)

                candidates.append(
                    {
                        "score": score,
                        "store_name": store_names.get(sid, sid),
                        "as_of_week_start": w,
                        "store_id": sid,
                        "issue_type_id": iid,
                        "confidence": conf_val,
                        "evidence_feedback_ids": ";".join(ev_ids),
                    }
                )

        # Deterministic rank independent of arbitrary store_id/feedback_id relabeling
        candidates.sort(key=lambda r: (-r["score"], r["store_name"], r["issue_type_id"]))
        chosen = candidates[:max_per_week]
        for c in chosen:
            recent_flagged[(c["store_id"], c["issue_type_id"])] = wi
            if w in target_set:
                flags.append({col: c[col] for col in FLAG_COLS})

    return pd.DataFrame(flags, columns=FLAG_COLS)
