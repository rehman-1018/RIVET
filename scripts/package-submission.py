#!/usr/bin/env python3
"""
Deterministic RT-05 submission manifest & ZIP packager / verifier.

Usage:
    python scripts/package-submission.py --verify-only   # Verify hygiene, deliverables & existing manifest without modifying ZIP
    python scripts/package-submission.py                 # Recompute MANIFEST_SHA256.txt & build/verify RIVET_RT05_FINAL_SUBMISSION.zip
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZIP_PATH = ROOT / "RIVET_RT05_FINAL_SUBMISSION.zip"
MANIFEST_PATH = ROOT / "MANIFEST_SHA256.txt"

EXCLUDED_DIRS = {
    "node_modules",
    ".next",
    ".git",
    ".venv",
    ".vitest",
    "coverage",
    "__pycache__",
    ".pytest_cache",
    "playwright-report",
    "test-results",
    ".supabase",
    "backups",
}

EXCLUDED_FILES = {
    ".env",
    ".env.local",
    ".env.production",
    ".env.production.local",
    ".env.development.local",
    "tsconfig.tsbuildinfo",
    "MANIFEST_SHA256.txt",
    ".DS_Store",
}

REQUIRED_DELIVERABLES = [
    "README.md",
    "evaluate.py",
    ".env.example",
    "package.json",
    "data/feedback.csv",
    "data/feedback_labels_train.csv",
    "data/issue_taxonomy.csv",
    "data/store_master.csv",
    "data/week_calendar.csv",
    "data/emerging_incidents_train.csv",
    "submission/R5_predictions.csv",
    "submission/R5_emerging_flags.csv",
    "submission/detector_cmd.txt",
    "FULL_CODE/detect.py",
    "FULL_CODE/classifier.py",
    "FULL_CODE/detector.py",
    "FULL_CODE/train_eval.py",
    "src/lib/r5-classifier.ts",
    "src/lib/r5-model-weights.json",
    "src/lib/r5-detector.ts",
    "src/lib/r5-flags.ts",
]


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_excluded_file(fname: str, rel: str) -> bool:
    if fname in EXCLUDED_FILES:
        return True
    if fname.startswith(".env.") and fname.endswith(".local"):
        return True
    if fname.startswith("stage_") and fname.endswith((".md", ".ps1")):
        return True
    if fname.endswith((".zip", ".log", ".tsbuildinfo", ".pyc")):
        return True
    if "supabase/.temp/" in rel:
        return True
    return False


def collect_files() -> list[Path]:
    files: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        rel_dir = Path(dirpath).relative_to(ROOT).as_posix()
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in EXCLUDED_DIRS and not (rel_dir == "supabase" and d == ".temp")
        )
        for fname in sorted(filenames):
            fpath = Path(dirpath) / fname
            rel = fpath.relative_to(ROOT).as_posix()
            if is_excluded_file(fname, rel):
                continue
            files.append(fpath)
    return sorted(files, key=lambda p: p.relative_to(ROOT).as_posix())


def verify_deliverables() -> None:
    missing = [rel for rel in REQUIRED_DELIVERABLES if not (ROOT / rel).exists()]
    if missing:
        raise RuntimeError(f"Missing required deliverables: {missing}")
    for rel in ("submission/R5_predictions.csv", "submission/R5_emerging_flags.csv", "submission/detector_cmd.txt"):
        raw = (ROOT / rel).read_bytes()
        if b"\r\n" in raw:
            raise RuntimeError(f"Deliverable {rel} contains CRLF (\\r\\n); LF line endings required.")


def main() -> None:
    ap = argparse.ArgumentParser(description="Verify or package RT-05 submission manifest and ZIP")
    ap.add_argument("--verify-only", action="store_true", help="Check deliverables & hygiene without writing manifest/ZIP")
    args = ap.parse_args()

    verify_deliverables()
    files = collect_files()
    if args.verify_only:
        print(f"VERIFY_OK: deliverables=present, lf_endings=clean, clean_files={len(files)}")
        return

    manifest_lines: list[str] = []
    file_hashes: dict[str, str] = {}
    for fpath in files:
        rel = fpath.relative_to(ROOT).as_posix()
        digest = sha256_bytes(fpath.read_bytes())
        file_hashes[rel] = digest
        manifest_lines.append(f"{digest}  rivet/{rel}")

    MANIFEST_PATH.write_bytes(("\n".join(manifest_lines) + "\n").encode("utf-8"))

    with zipfile.ZipFile(ZIP_PATH, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for fpath in files:
            rel = fpath.relative_to(ROOT).as_posix()
            zf.write(fpath, arcname=f"rivet/{rel}")
        zf.write(MANIFEST_PATH, arcname="rivet/MANIFEST_SHA256.txt")

    with zipfile.ZipFile(ZIP_PATH, "r") as zf:
        corrupt = zf.testzip()
        if corrupt is not None:
            raise RuntimeError(f"Corrupt ZIP entry: {corrupt}")
        names = zf.namelist()
        secret_hits = [
            n
            for n in names
            if ((n.endswith("/.env") or "/.env." in n.lower()) and not n.endswith("/.env.example"))
            or any(bad in n.lower() for bad in ["node_modules/", ".next/", ".git/", "supabase/.temp/", ".zip", ".tsbuildinfo", "backups/"])
        ]
        if secret_hits:
            raise RuntimeError(f"Forbidden paths in ZIP: {secret_hits}")

        for rel, expected_digest in file_hashes.items():
            if sha256_bytes(zf.read(f"rivet/{rel}")) != expected_digest:
                raise RuntimeError(f"Manifest hash mismatch for {rel}")

        with tempfile.TemporaryDirectory() as tmpdir:
            zf.extractall(tmpdir)
            for req in REQUIRED_DELIVERABLES:
                if not (Path(tmpdir) / "rivet" / req).exists():
                    raise RuntimeError(f"Missing required file in extracted archive: {req}")

    zip_sha = sha256_bytes(ZIP_PATH.read_bytes())
    print(f"ZIP_PATH={ZIP_PATH}")
    print(f"ZIP_BYTES={ZIP_PATH.stat().st_size}")
    print(f"FILE_COUNT={len(file_hashes) + 1}")
    print(f"MANIFEST_ENTRIES={len(file_hashes)}")
    print(f"ZIP_SHA256={zip_sha}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"PACKAGE_ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
