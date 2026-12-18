"""Verification suite for causal cutoff, disguised IDs, and shifted dates invariance."""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path
import pandas as pd


def test_disguised_and_causal(r5_data: Path) -> None:
    fb = pd.read_csv(r5_data / "feedback.csv", dtype=str, keep_default_na=False)
    sm = pd.read_csv(r5_data / "store_master.csv", dtype=str, keep_default_na=False)
    tr = pd.read_csv(r5_data / "feedback_labels_train.csv", dtype=str, keep_default_na=False)
    tax = pd.read_csv(r5_data / "issue_taxonomy.csv", dtype=str, keep_default_na=False)
    wc = pd.read_csv(r5_data / "week_calendar.csv", dtype=str, keep_default_na=False)

    # Disguise store_ids, feedback_ids, and shift all dates by +10 weeks (70 days)
    st_map = {sid: f"DSG-ST-{i:04d}" for i, sid in enumerate(sorted(sm["store_id"].unique()), 1)}
    fb_map = {fid: f"DSG-FB-{i:06d}" for i, fid in enumerate(fb["feedback_id"], 1)}

    shift = pd.Timedelta(days=70)
    sm_d = sm.copy()
    sm_d["store_id"] = sm_d["store_id"].map(st_map)

    fb_d = fb.copy()
    fb_d["feedback_id"] = fb_d["feedback_id"].map(fb_map)
    fb_d["store_id"] = fb_d["store_id"].map(lambda s: st_map.get(s, "") if s else "")
    fb_d["created_at"] = (pd.to_datetime(fb_d["created_at"]) + shift).dt.strftime("%Y-%m-%dT%H:%M:%S")

    tr_d = tr.copy()
    tr_d["feedback_id"] = tr_d["feedback_id"].map(fb_map)

    wc_d = wc.copy()
    wc_d["week_start"] = (pd.to_datetime(wc_d["week_start"]) + shift).dt.strftime("%Y-%m-%d")
    wc_d["week_end"] = (pd.to_datetime(wc_d["week_end"]) + shift).dt.strftime("%Y-%m-%d")

    target_shifted = (pd.Timestamp("2026-07-13") + shift).strftime("%Y-%m-%d")
    cutoff_shifted = pd.Timestamp(target_shifted) + pd.Timedelta(days=7)

    with tempfile.TemporaryDirectory() as td1, tempfile.TemporaryDirectory() as td2:
        p1, p2 = Path(td1), Path(td2)
        for p, fb_cur in ((p1, fb_d), (p2, fb_d.copy())):
            # On copy 2, corrupt future text AFTER cutoff to prove future rows are never read
            if fb_cur is not fb_d:
                fut_mask = pd.to_datetime(fb_cur["created_at"]) >= cutoff_shifted
                fb_cur.loc[fut_mask, "text"] = "FUTURE CORRUPTED TEXT " * 3
            fb_cur.to_csv(p / "feedback.csv", index=False)
            sm_d.to_csv(p / "store_master.csv", index=False)
            tr_d.to_csv(p / "feedback_labels_train.csv", index=False)
            tax.to_csv(p / "issue_taxonomy.csv", index=False)
            wc_d.to_csv(p / "week_calendar.csv", index=False)

        root = Path(__file__).resolve().parents[1]
        out1, out2 = p1 / "flags.csv", p2 / "flags.csv"
        for fb_in, out_f in ((p1 / "feedback.csv", out1), (p2 / "feedback.csv", out2)):
            subprocess.run(
                [sys.executable, str(root / "FULL_CODE/detect.py"), "--feedback", str(fb_in), "--as-of", target_shifted, "--out", str(out_f)],
                check=True,
                cwd=str(root),
            )

        f1 = pd.read_csv(out1, dtype=str, keep_default_na=False)
        f2 = pd.read_csv(out2, dtype=str, keep_default_na=False)
        assert list(f1.columns) == ["as_of_week_start", "store_id", "issue_type_id", "confidence", "evidence_feedback_ids"]
        assert len(f1) <= 3 and len(f1) >= 1, f"Unexpected flag count: {len(f1)}"
        assert f1.equals(f2), "Causal violation: corrupting future rows changed output!"
        # Confirm every cited evidence feedback_id was strictly <= cutoff_shifted
        allowed_ids = set(fb_d.loc[pd.to_datetime(fb_d["created_at"]) < cutoff_shifted, "feedback_id"])
        for ids_str in f1["evidence_feedback_ids"]:
            ids = [x for x in ids_str.split(";") if x]
            assert len(ids) >= 2
            assert all(x in allowed_ids for x in ids), "Flag cited future feedback_id!"
        assert all(w == target_shifted for w in f1["as_of_week_start"])
        assert b"\r\n" not in out1.read_bytes(), "Output CSV must use LF line endings"
        print("DISGUISED_CAUSAL_TEST_PASS:", len(f1), "flags verified for shifted week", target_shifted)

    # Fallback invariance: --feedback placed alone in an isolated directory falls back cleanly to repo data/ reference files
    with tempfile.TemporaryDirectory() as td_iso:
        iso_dir = Path(td_iso)
        iso_fb = iso_dir / "feedback.csv"
        iso_out = iso_dir / "flags_iso.csv"
        iso_fb.write_bytes((r5_data / "feedback.csv").read_bytes())
        subprocess.run(
            [sys.executable, str(root / "FULL_CODE/detect.py"), "--feedback", str(iso_fb), "--as-of", "2026-07-13", "--out", str(iso_out)],
            check=True,
            cwd=str(root),
        )
        f_iso = pd.read_csv(iso_out, dtype=str, keep_default_na=False)
        assert len(f_iso) <= 3 and len(f_iso) >= 1, f"Unexpected isolated fallback flag count: {len(f_iso)}"
        assert b"\r\n" not in iso_out.read_bytes(), "Fallback output CSV must use LF line endings"
        print("FALLBACK_ISOLATED_FEEDBACK_PASS:", len(f_iso), "flags verified")


if __name__ == "__main__":
    data_path = Path(sys.argv[1])
    test_disguised_and_causal(data_path)
