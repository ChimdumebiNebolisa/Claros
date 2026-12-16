"""Validated, shell-free Uvicorn entrypoint for the production image."""

from __future__ import annotations

import os
import re
import time
from threading import Timer

import uvicorn

_PORT_PATTERN = re.compile(r"[1-9][0-9]{0,4}")


def parse_port(value: str) -> int:
    """Return a valid TCP port without passing arbitrary text to the process."""
    if _PORT_PATTERN.fullmatch(value) is None:
        raise ValueError("PORT must be an integer from 1 through 65535")
    port = int(value)
    if port > 65_535:
        raise ValueError("PORT must be an integer from 1 through 65535")
    return port


def uvicorn_options(port: int) -> dict[str, object]:
    """Build the single-process Cloud Run options without development flags."""
    return {
        "app": "backend.main:app",
        "host": "0.0.0.0",  # noqa: S104 - Cloud Run requires the container interface.
        "port": port,
        "workers": 1,
        "access_log": False,
        "server_header": False,
        "proxy_headers": False,
        "timeout_keep_alive": 5,
    }


def main() -> None:
    port = parse_port(os.environ.get("PORT", "8080"))
    deadline = os.environ.get("CLAROS_CONTAINER_DEADLINE_MS")
    if deadline is not None:
        remaining = int(deadline) / 1000 - time.time()
        if remaining <= 0 or remaining > 600:
            raise ValueError("container runtime window is invalid or has ended")
        # Exiting PID 1 stops the container even if an active request stalls.
        timer = Timer(remaining, os._exit, args=(0,))
        timer.daemon = True
        timer.start()
    uvicorn.run(**uvicorn_options(port))


if __name__ == "__main__":
    main()
