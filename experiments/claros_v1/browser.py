"""Opt-in synthetic Playwright trial. Use only after a local production build."""

import argparse
import json
import secrets
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import uvicorn

from backend.config import Settings
from backend.main import create_app

from .pilot import Budgeted


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("output", type=Path)
    args.add_argument("--authorized", action="store_true")
    args.add_argument("--local-speech", choices=("chrome", "msedge"))
    args.add_argument("--playback-check", action="store_true")
    parsed = args.parse_args()
    if parsed.playback_check and not parsed.local_speech:
        raise SystemExit("Playback checks require --local-speech")
    if not parsed.local_speech and not parsed.authorized:
        raise SystemExit("Requires separate authorization for up to 35 US cents (16 calls)")
    script = "speech.mjs" if parsed.local_speech else "browser.mjs"
    if parsed.playback_check:
        script = "playback.mjs"
    if not Path("dist/index.html").is_file():
        raise SystemExit("Build the production workspace first")
    output = parsed.output.resolve()
    output.mkdir(exist_ok=False, parents=True)
    with tempfile.TemporaryDirectory() as storage, socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        settings = Settings(
            _env_file=None,
            environment="test",
            public_origin=origin,
            cookie_secret=secrets.token_hex(32),
            review_token_secret=secrets.token_hex(32),
            storage_backend="local",
            local_storage_path=Path(storage),
            semantic_engine="current",
            realtime_engine="current" if parsed.local_speech else "openai",
            transcription_scope_verified=False,
            openai_api_key=None if parsed.local_speech else Settings().openai_api_key,
        )
        app = create_app(settings=settings, dist_path=Path("dist").resolve())
        engine = app.state.assignment_service.tutor
        if not parsed.local_speech and not engine.provider:
            raise SystemExit("Provider unavailable")
        budget = Budgeted(engine.provider, calls=16, cents=35, input_rate=75, output_rate=450)
        if not parsed.local_speech:
            engine.provider = budget
        server = uvicorn.Server(
            uvicorn.Config(
                app, access_log=False, log_level="error", proxy_headers=False, server_header=False
            )
        )
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(0.1)
            if not server.started:
                raise RuntimeError("Browser server did not start")
            node = shutil.which("node")
            if not node:
                raise SystemExit("Missing node")
            subprocess.run(  # noqa: S603 - fixed local script and argument vector, no shell
                [
                    node,
                    str(Path(__file__).with_name(script)),
                    origin,
                    str(output),
                    parsed.local_speech or "live",
                ],
                check=True,
                timeout=300,
            )
        finally:
            server.should_exit = True
            thread.join(12)
            (output / "usage.json").write_text(
                json.dumps(
                    {
                        "calls": budget.log,
                        "reserved_cents": 35 - budget.remaining / 1e6,
                        "blocked": budget.blocked,
                    },
                    indent=2,
                ),
                encoding="utf8",
            )


if __name__ == "__main__":
    main()
