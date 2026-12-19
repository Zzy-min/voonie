"""CER/latency evaluator. Cloud calls require explicit opt-in; no model downloads."""
import argparse
import asyncio
import json
import math
import os
from pathlib import Path
import statistics
import time
import unicodedata


def normalize(text: str) -> str:
    return "".join(c.lower() for c in text if not c.isspace() and not unicodedata.category(c).startswith("P"))


def audio_path(root: Path, filename: str) -> Path:
    base = root.resolve()
    candidate = (base / filename).resolve()
    if not candidate.is_relative_to(base) or not candidate.is_file():
        raise ValueError("Sample path must be an existing file within the selected audio directory")
    return candidate


def edit_distance(reference: str, hypothesis: str) -> int:
    previous = list(range(len(hypothesis) + 1))
    for i, a in enumerate(reference, 1):
        current = [i]
        for j, b in enumerate(hypothesis, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j - 1] + (a != b)))
        previous = current
    return previous[-1]


def score(cases, results):
    by_id = {row["id"]: row for row in results}
    expected = {row["id"] for row in cases}
    if len(expected) != len(cases) or len(by_id) != len(results) or set(by_id) != expected:
        raise ValueError("Results must contain exactly one response per case")
    rows = []
    for case in cases:
        result = by_id[case["id"]]
        ref, hyp = normalize(case["reference"]), normalize(result["text"])
        if not ref:
            raise ValueError("Empty reference")
        elapsed = float(result["seconds"])
        if elapsed < 0 or not math.isfinite(elapsed):
            raise ValueError("Invalid elapsed seconds")
        rows.append({"id": case["id"], "kind": case["kind"], "edits": edit_distance(ref, hyp),
                     "reference_chars": len(ref), "seconds": elapsed})
    return {"cases": rows, "character_error_rate": sum(r["edits"] for r in rows) / sum(r["reference_chars"] for r in rows),
            "median_seconds": statistics.median(r["seconds"] for r in rows),
            "max_seconds": max(r["seconds"] for r in rows),
            "streaming_first_text_seconds": None,
            "note": "Synthetic speech is a smoke test, not real-world accuracy or streaming evidence."}


async def transcribe(cases, audio_dir, model_path, beam, hotwords):
    os.environ["HF_HUB_OFFLINE"] = "1"
    for name in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
        os.environ[name] = "1"
    from voonie.backend.app.core.config import Settings
    from voonie.backend.app.providers.asr import LocalWhisperASRProvider
    model = Path(model_path).resolve()
    if not (model / "model.bin").is_file():
        raise ValueError("Use a complete existing local model directory; downloads are disabled")
    provider = LocalWhisperASRProvider(Settings(LOCAL_ASR_MODEL=str(model), LOCAL_ASR_BEAM_SIZE=beam,
                                                LOCAL_ASR_HOTWORDS=hotwords))
    rows = []
    try:
        await asyncio.to_thread(provider._get_model)
        for case in cases:
            audio = audio_path(Path(audio_dir), case["audio"]).read_bytes()
            started = time.perf_counter()
            text = await provider.transcribe(audio, case["audio"])
            rows.append({"id": case["id"], "text": text, "seconds": time.perf_counter() - started})
    finally:
        provider._executor.shutdown(wait=True)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cases", type=Path, default=Path(__file__).with_name("cases.json"))
    parser.add_argument("--results", type=Path, help="Score existing results without loading an ASR model")
    parser.add_argument("--audio-dir", type=Path)
    parser.add_argument("--model-path", type=Path)
    parser.add_argument("--beam", type=int, choices=[1, 3, 5], default=5)
    parser.add_argument("--hotwords", default="")
    parser.add_argument("--engine", choices=["local", "dashscope"], default="local")
    parser.add_argument("--allow-cloud", action="store_true", help="Explicitly allow the selected synthetic clips to leave this computer")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    cases = json.loads(args.cases.read_text(encoding="utf-8-sig"))
    if not cases:
        parser.error("No evaluation cases")
    if args.output.exists():
        parser.error("Output exists; select a new path")
    if args.results:
        results = json.loads(args.results.read_text(encoding="utf-8-sig"))
    elif args.engine == "dashscope":
        if not args.allow_cloud or not args.audio_dir or any(case.get("kind") != "synthetic" for case in cases):
            parser.error("Cloud smoke requires --allow-cloud, --audio-dir and synthetic-only cases")
        results = asyncio.run(transcribe_cloud(cases, args.audio_dir))
    elif args.audio_dir and args.model_path:
        results = asyncio.run(transcribe(cases, args.audio_dir, args.model_path, args.beam, args.hotwords))
    else:
        parser.error("Provide --results or both --audio-dir and --model-path")
    report = score(cases, results)
    if args.engine == "dashscope":
        from voonie.backend.app.core.config import Settings
        metadata = {"engine": "dashscope", "model": Settings().DASHSCOPE_ASR_MODEL, "region": "cn-beijing"}
    else:
        metadata = {"engine": "local", "beam": args.beam, "hotwords": args.hotwords, "cpu_threads": 1,
                    "model": args.model_path.name if args.model_path else None}
    args.output.write_text(json.dumps({"report": report, "results": results, "settings": metadata}, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))


async def transcribe_cloud(cases, audio_dir):
    import httpx
    from voonie.backend.app.core.config import Settings
    from voonie.backend.app.core.exceptions import ApiError
    from voonie.backend.app.providers.dashscope_asr import DashScopeASRProvider
    settings = Settings()
    if not settings.DASHSCOPE_API_KEY:
        raise SystemExit("DASHSCOPE_API_KEY is not configured")
    rows = []
    # Reuse TLS connections, keep test calls sequential, and never retry automatically.
    async with httpx.AsyncClient(follow_redirects=False) as client:
        provider = DashScopeASRProvider(settings, client)
        for case in cases:
            audio = audio_path(audio_dir, case["audio"]).read_bytes()
            started = time.perf_counter()
            try:
                text = await provider.transcribe(audio, case["audio"])
            except ApiError as error:
                raise SystemExit(f"Cloud smoke stopped: {error.code}; no automatic retry") from None
            rows.append({"id": case["id"], "text": text, "seconds": time.perf_counter() - started})
    return rows


if __name__ == "__main__":
    main()
