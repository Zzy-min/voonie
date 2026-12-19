"""Start an isolated Voling instance and run the k6 load suite against it.

Safety boundaries (this script cannot reach production):
- throwaway SQLite database and media directory inside a temp folder
- every paid provider key cleared; mock ASR / LLM / image / embedding providers
- optional artificial mock latency (VOLING_MOCK_ASR_DELAY, VOLING_MOCK_IMAGE_DELAY)
- compute channel (VOLING_COMPUTE) and worker socket disabled
- binds to 127.0.0.1 only

Usage:
  python backend/load/run_isolated.py --scenario staged --scale 0.1 \
      --stage-duration 20s --k6 /path/to/k6.exe
  python backend/load/run_isolated.py --scenario both --scale 1 --keep

Environment:
  K6_BIN              k6 executable (or pass --k6)
"""
import argparse
import json
import os
import secrets
import shutil
import sqlite3
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

LOAD_DIR = Path(__file__).resolve().parent
REPO_ROOT = LOAD_DIR.parents[1]          # .../voonie
REPO_PARENT = REPO_ROOT.parent           # directory containing the voonie package
K6_SCRIPT = LOAD_DIR / "k6_voling.js"


def clear_paid_environment(env):
    """Guarantee the isolated instance can never make a paid call."""
    for key in ("DASHSCOPE_API_KEY", "ARK_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY",
                "WECHAT_APP_SECRET", "VOLING_WORKER_TOKEN"):
        env[key] = ""
    env.update({
        "ASR_PROVIDER": "auto",
        "LOCAL_ASR_ENABLED": "false",
        "ALLOW_MOCK_ASR": "true",
        "IMAGE_PROVIDER": "auto",
        "CONTENT_REVIEW_ENABLED": "false",
        "IMAGE_CONTENT_REVIEW_ENABLED": "false",
        "WECHAT_CONTENT_REVIEW_ENABLED": "false",
        "HARDWARE_ENABLED": "false",
        "HARDWARE_SPEECH_ENABLED": "false",
        "HARDWARE_AUTO_COMIC_ENABLED": "false",
        "REQUIRE_WECHAT_BINDING": "false",
        "ARQ_INLINE": "true",
        "TESTING": "false",
        "PRODUCTION": "false",
        "VOLING_COMPUTE": "0",
        "VOLING_WORKER_SOCKET": "",
        "VOLING_WORKER_PERCENT": "0",
        "COMIC_HOURLY_LIMIT": "1000000",
        "CHAT_HOURLY_LIMIT": "1000000",
        "LOGIN_FAILED_HOURLY_LIMIT": "1000000",
        # Device-account VUs are guests; raise the two-trial-generation product
        # rule so comic creation at scale is not blocked by the guest quota.
        "VOLING_GUEST_GENERATION_LIMIT": "1000000",
        # Match the production concurrency shape (voice 3, comic 2).
        "DASHSCOPE_ASR_MAX_PENDING": "3",
        "INLINE_JOB_CONCURRENCY": "2",
    })
    env.pop("VOLING_WORKER_SOCKET", None)


def create_schema(database_url):
    """Create the current model schema on the throwaway database."""
    os.environ["DATABASE_URL"] = database_url
    clear_paid_environment(os.environ)
    sys.path.insert(0, str(REPO_PARENT))
    from sqlalchemy import create_engine
    from voonie.backend.app.db.models import Base
    sync_url = database_url.replace("+aiosqlite", "")
    engine = create_engine(sync_url)
    Base.metadata.create_all(engine)
    engine.dispose()


def wait_ready(base_url, process, timeout=90):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(f"{base_url}/health/ready", timeout=2) as response:
                if response.status == 200:
                    return True
        except Exception:
            time.sleep(0.5)
    return False


def fetch_metrics(base_url, token):
    request = urllib.request.Request(f"{base_url}/internal/metrics",
                                     headers={"X-Metrics-Token": token})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))
    except Exception:
        return None


class MetricsSampler:
    def __init__(self, base_url, token, interval=2.0):
        self.base_url, self.token, self.interval = base_url, token, interval
        self.peaks = {}
        self.last = None
        self.samples = 0
        self._stop = threading.Event()
        self._thread = None

    def _sample(self):
        metrics = fetch_metrics(self.base_url, self.token)
        if not metrics:
            return
        self.samples += 1
        self.last = metrics
        for name, gate in (metrics.get("gates") or {}).items():
            used = (gate.get("active") or 0) + (gate.get("waiting") or 0)
            key = f"gate_{name}_max_used"
            self.peaks[key] = max(self.peaks.get(key, 0), used)
        key = "voice_processing_max"
        self.peaks[key] = max(self.peaks.get(key, 0), metrics.get("voice_processing") or 0)
        http = metrics.get("http") or {}
        for field in ("total", "5xx", "503"):
            key = f"http_{field}_max"
            self.peaks[key] = max(self.peaks.get(key, 0), http.get(field) or 0)

    def _run(self):
        while not self._stop.is_set():
            self._sample()
            self._stop.wait(self.interval)

    def start(self):
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        self._sample()


def peak_memory_bytes(pid):
    """Peak RSS of the server process: /proc on Linux, PowerShell on Windows."""
    try:
        status = Path(f"/proc/{pid}/status").read_text()
        for line in status.splitlines():
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) * 1024
    except OSError:
        pass
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             f"(Get-Process -Id {pid}).PeakWorkingSet64"],
            capture_output=True, text=True, timeout=30)
        return int(result.stdout.strip())
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def run_k6(k6_bin, base_url, scenario, args, extra_env):
    env = dict(os.environ)
    env.update(extra_env)
    env.update({
        "BASE_URL": base_url,
        "K6_SCENARIO": scenario,
        "K6_SCALE": str(args.scale),
        "K6_STAGE_DURATION": args.stage_duration,
        "K6_SLEEP": str(args.sleep),
        "K6_VOICE_PCT": str(args.voice_pct),
        "K6_COMIC_PCT": str(args.comic_pct),
        "K6_POLL_PCT": str(args.poll_pct),
        "K6_USERS": str(args.users),
    })
    started = time.monotonic()
    result = subprocess.run([k6_bin, "run", str(K6_SCRIPT)],
                            capture_output=True, text=True, env=env,
                            cwd=str(REPO_PARENT))
    return {
        "scenario": scenario,
        "returncode": result.returncode,
        "seconds": round(time.monotonic() - started, 1),
        "stdout_tail": result.stdout[-4000:],
        "stderr_tail": result.stderr[-2000:],
    }


def drain(path, timeout=180):
    """Include the outcomes of work still pending when k6 stops."""
    start = time.monotonic()
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        while True:
            voice = dict(db.execute(
                "SELECT CASE WHEN status='draft' AND trim(coalesce(redacted_text,''))='' "
                "THEN 'empty' ELSE status END AS outcome, count(*) FROM diary_entries "
                "WHERE input_type='voice' GROUP BY outcome"))
            jobs = dict(db.execute("SELECT status, count(*) FROM jobs GROUP BY status"))
            elapsed = time.monotonic() - start
            pending = voice.get("processing") or jobs.keys() & {"queued", "leased", "running"}
            if not pending or elapsed >= timeout:
                return {"voice": voice, "jobs": jobs, "seconds": round(elapsed, 2),
                        "ok": set(voice) <= {"draft"} and set(jobs) <= {"done"}}
            time.sleep(1)
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="0 picks a free port")
    parser.add_argument("--scenario", default="staged",
                        choices=["staged", "spike", "both", "none"])
    parser.add_argument("--scale", type=float, default=1.0)
    parser.add_argument("--stage-duration", default="2m")
    parser.add_argument("--sleep", type=float, default=2.5)
    parser.add_argument("--voice-pct", type=float, default=None,
                        help="default 1 (staged) / 10 (spike)")
    parser.add_argument("--comic-pct", type=float, default=0.2)
    parser.add_argument("--poll-pct", type=float, default=2.0)
    parser.add_argument("--users", type=int, default=0, help="0 = ceil(500*scale)")
    parser.add_argument("--k6", default=os.getenv("K6_BIN", "k6"))
    parser.add_argument("--mock-asr-delay", default=os.getenv("VOLING_MOCK_ASR_DELAY", "3-6"))
    parser.add_argument("--mock-image-delay", default=os.getenv("VOLING_MOCK_IMAGE_DELAY", "15-25"))
    parser.add_argument("--keep", action="store_true", help="keep the temp directory")
    parser.add_argument("--serve", type=float, default=0,
                        help="keep the instance running this many seconds (manual poking)")
    parser.add_argument("--log-level", default="warning")
    parser.add_argument("--output", help="write the JSON summary to this file")
    args = parser.parse_args()

    if args.voice_pct is None:
        args.voice_pct = 10.0 if args.scenario == "spike" else 1.0
    if not args.users:
        args.users = max(10, int(500 * args.scale + 0.999))

    port = args.port or free_port()
    base_url = f"http://127.0.0.1:{port}"
    work_dir = Path(tempfile.mkdtemp(prefix="voling-load-"))
    database_url = f"sqlite+aiosqlite:///{(work_dir / 'load.db').as_posix()}"
    metrics_token = secrets.token_hex(32)

    env = dict(os.environ)
    clear_paid_environment(env)
    env.update({
        "DATABASE_URL": database_url,
        "TEMP_MEDIA_DIR": str(work_dir / "media"),
        "JWT_SECRET": secrets.token_hex(32),
        "VOLING_METRICS_TOKEN": metrics_token,
        "VOLING_MOCK_ASR_DELAY": args.mock_asr_delay,
        "VOLING_MOCK_IMAGE_DELAY": args.mock_image_delay,
        "PYTHONUTF8": "1",
    })

    summary = {"base_url": base_url, "work_dir": str(work_dir), "runs": []}
    # NOTE: the metrics token is deliberately NOT written into the summary
    # file (redaction consistency); --serve prints it to the console only.
    process = None
    log_path = work_dir / "server.log"
    log_handle = open(log_path, "w", encoding="utf-8")
    try:
        create_schema(database_url)
        process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "voonie.backend.app.main:app",
             "--host", "127.0.0.1", "--port", str(port), "--log-level", args.log_level],
            cwd=str(REPO_PARENT), env=env,
            stdout=log_handle, stderr=subprocess.STDOUT, text=True)
        if not wait_ready(base_url, process):
            log_handle.flush()
            tail = log_path.read_text(encoding="utf-8", errors="replace")[-3000:]
            raise RuntimeError(f"isolated instance failed to start:\n{tail}")
        print(f"isolated instance ready at {base_url} (pid {process.pid})", flush=True)

        sampler = MetricsSampler(base_url, metrics_token)
        sampler.start()
        if args.serve:
            print(f"serving for {args.serve}s; metrics token={metrics_token}", flush=True)
            time.sleep(args.serve)
        scenarios = ["staged", "spike"] if args.scenario == "both" else [args.scenario]
        for scenario in scenarios:
            if scenario == "none":
                break
            print(f"running k6 scenario={scenario} scale={args.scale}", flush=True)
            run = run_k6(args.k6, base_url, scenario, args, env)
            summary["runs"].append(run)
            print(f"scenario {scenario} exit={run['returncode']} "
                  f"({run['seconds']}s)", flush=True)
        summary["drain"] = drain(work_dir / "load.db")
        sampler.stop()
        summary["metrics_peaks"] = sampler.peaks
        summary["metrics_samples"] = sampler.samples
        summary["metrics_last"] = sampler.last
        summary["server_peak_memory_bytes"] = peak_memory_bytes(process.pid)
    finally:
        if process is not None:
            process.terminate()
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                process.kill()
        log_handle.close()
        if args.keep:
            summary["work_dir_kept"] = str(work_dir)
        else:
            shutil.rmtree(work_dir, ignore_errors=True)

    text = json.dumps(summary, indent=2, ensure_ascii=False)
    print(text)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    failed = [run for run in summary["runs"] if run["returncode"] != 0]
    return 1 if failed or not summary["drain"]["ok"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
