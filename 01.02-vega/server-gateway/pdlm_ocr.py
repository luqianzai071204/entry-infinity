#!/usr/bin/env python3
"""PDLM OCR queue.

Only scans PDFs that lack a usable text layer.  Originals are never modified:
OCR output goes to a separate `_derived/ocr` directory, and a sidecar text file
is kept next to the output PDF.  The formal archive tree remains canonical.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

LIB = Path("<home>/Documents/archives/chatgpt/library")
DEFAULT_OUT = LIB / "_derived" / "ocr"
DEFAULT_INPUT = Path("<home>/Documents/archives/chatgpt/inbox-pdf")


def has_text_layer(pdf: Path, min_chars: int = 50) -> tuple[bool, int]:
    try:
        p = subprocess.run(
            ["pdftotext", "-l", "3", "-q", str(pdf), "-"],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except Exception:
        return False, 0
    chars = len((p.stdout or "").strip())
    return chars >= min_chars, chars


def run_ocr(pdf: Path, out: Path, language: str) -> dict:
    out.parent.mkdir(parents=True, exist_ok=True)
    sidecar = out.with_suffix(".txt")
    cmd = [
        "ocrmypdf", "--force-ocr", "--jobs", "1",
        "--language", language,
        "--sidecar", str(sidecar),
        "--output-type", "pdf",
        str(pdf), str(out),
    ]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    text = sidecar.read_text(encoding="utf-8", errors="replace") if sidecar.exists() else ""
    return {
        "source": str(pdf),
        "output": str(out),
        "sidecar": str(sidecar) if sidecar.exists() else "",
        "rc": p.returncode,
        "chars": len(text.strip()),
        "text_path": str(sidecar) if sidecar.exists() else "",
        "stderr": (p.stderr or "")[-400:],
    }


def scan(input_path: Path, out_dir: Path, force: bool, language: str, limit: int) -> int:
    out_dir.mkdir(parents=True, exist_ok=True)
    if input_path.is_file():
        pdfs = [input_path]
    elif input_path.is_dir():
        pdfs = sorted(input_path.glob("*.pdf"))
    else:
        print(json.dumps({"ok": False, "error": "input_missing", "input": str(input_path)}, ensure_ascii=False))
        return 1
    if limit:
        pdfs = pdfs[:limit]
    records = []
    for pdf in pdfs:
        txt_ok, txt_chars = has_text_layer(pdf)
        if txt_ok and not force:
            records.append({"source": str(pdf), "skipped": "text_layer", "chars": txt_chars})
            continue
        stem = pdf.stem
        out = out_dir / f"{stem}.ocr.pdf"
        sidecar = out.with_suffix(".txt")
        if not force and out.exists() and out.stat().st_mtime >= pdf.stat().st_mtime:
            records.append({
                "source": str(pdf),
                "skipped": "ocr_output_fresh",
                "output": str(out),
                "sidecar": str(sidecar) if sidecar.exists() else "",
            })
            continue
        rec = run_ocr(pdf, out, language)
        rec["text_layer_before"] = txt_chars
        records.append(rec)
    manifest = {"ok": True, "input": str(input_path), "out": str(out_dir), "records": records}
    (out_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="PDLM OCR queue")
    ap.add_argument("scan", nargs="?")
    ap.add_argument("--input", default=str(DEFAULT_INPUT))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--language", default="chi_sim+eng")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--env-check", action="store_true")
    args = ap.parse_args()
    if args.env_check:
        print(json.dumps({
            "tesseract": subprocess.run(["tesseract", "--version"], capture_output=True, text=True).stdout.splitlines()[:1],
            "ocrmypdf": subprocess.run(["ocrmypdf", "--version"], capture_output=True, text=True).stdout.strip(),
            "langs": subprocess.run(["tesseract", "--list-langs"], capture_output=True, text=True).stdout.splitlines()[-5:],
        }, ensure_ascii=False, indent=2))
        return 0
    for exe in ("ocrmypdf", "tesseract", "pdftotext"):
        if not subprocess.run(["sh", "-lc", f"command -v {exe}"], capture_output=True).returncode == 0:
            print(json.dumps({"ok": False, "error": f"{exe}_missing"}, ensure_ascii=False))
            return 1
    return scan(Path(args.input).resolve(), Path(args.out).resolve(), args.force, args.language, args.limit)


if __name__ == "__main__":
    sys.exit(main())
