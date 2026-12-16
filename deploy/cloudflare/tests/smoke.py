"""Exercise the local Cloudflare Worker, R2 binding, and container restarts."""

# ruff: noqa: S101

from __future__ import annotations

import argparse
import hashlib
import json
import runpy
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx

BASE_URL = "http://127.0.0.1:18787"
ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT / "output" / "cloudflare" / "smoke"


def eventually_stopped(client: httpx.Client) -> None:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if client.get("/__smoke/running").json() is False:
            return
        time.sleep(0.5)
    raise RuntimeError("The local container did not go to sleep")


def r2_preconditions(client: httpx.Client) -> None:
    route = "/__smoke/object"
    key = {"key": "assignments/synthetic-smoke/concurrency.txt"}
    original = b"synthetic worksheet evidence"
    headers = {
        "Content-Type": "text/plain",
        "X-Claros-SHA256": hashlib.sha256(original).hexdigest(),
    }
    created = client.put(
        route, params=key, headers={**headers, "If-None-Match": "*"}, content=original
    )
    if created.status_code == 412:
        state = client.get(route, params=key)
        assert state.status_code == 200
        assert (
            client.delete(
                route,
                params=key,
                headers={"X-Claros-Generation": state.headers["X-Claros-Generation"]},
            ).status_code
            == 204
        )
        created = client.put(
            route, params=key, headers={**headers, "If-None-Match": "*"}, content=original
        )
    assert created.status_code == 201, created.status_code
    expect = {"X-Claros-Generation": created.headers["X-Claros-Generation"]}

    def write() -> httpx.Response:
        return client.put(route, params=key, headers={**headers, **expect}, content=original)

    with ThreadPoolExecutor(max_workers=2) as pool:
        writes = list(pool.map(lambda _: write(), range(2)))
    assert sorted(response.status_code for response in writes) == [201, 412]
    assert client.delete(route, params=key, headers=expect).status_code == 412
    response = client.get(route, params=key, headers={"Range": "bytes=0-8"})
    assert response.status_code == 206
    assert response.content == original[:9]
    assert response.headers["Content-Range"] == f"bytes 0-8/{len(original)}"
    assert (
        client.delete(
            route,
            params=key,
            headers={"X-Claros-Generation": response.headers["X-Claros-Generation"]},
        ).status_code
        == 204
    )
    assert client.get(route, params=key).status_code == 404
    invalid = client.put(
        route,
        params=key,
        headers={**headers, "If-None-Match": "*", "X-Claros-SHA256": "0" * 64},
        content=original,
    )
    assert invalid.status_code == 503, invalid.status_code
    assert client.get(route, params=key).status_code == 404


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--storage-only", action="store_true")
    options = parser.parse_args()
    if options.storage_only:
        with httpx.Client(base_url=BASE_URL, timeout=90, trust_env=False) as edge:
            r2_preconditions(edge)
        print("R2 concurrency, range, integrity and guarded deletion passed.")
        return

    smoke = runpy.run_path(str(ROOT / "scripts" / "gate3-container-smoke.py"))
    smoke_client = smoke["HttpClient"]

    class CloudflareSmokeClient(smoke_client):
        def request(self, *args, **kwargs):
            # The basic instance can spend more than 30 seconds in the JVM
            # and validators. Keep the smoke timeout shorter than the API's.
            kwargs["timeout"] = max(kwargs.get("timeout", 0), 90)
            return super().request(*args, **kwargs)

    OUTPUT.mkdir(parents=True, exist_ok=True)
    with httpx.Client(base_url=BASE_URL, timeout=90, trust_env=False) as edge:
        eventually_stopped(edge)
        assert edge.get("/health").json()["layer"] == "edge"
        assert edge.get("/").status_code == 200
        assert edge.get("/app").status_code == 200
        assert edge.get("/__smoke/running").json() is False
        r2_preconditions(edge)
        assert edge.get("/__smoke/running").json() is False

        client = CloudflareSmokeClient(BASE_URL, allow_http=True)
        appendix = smoke["create_sample_assignment"](client, secure_cookie=False)
        inline = smoke["create_inline_assignment"](client, smoke["INLINE_FIXTURE"])
        evidence = [
            smoke["complete_one_answer"](
                client,
                inline,
                expected_placement="inline",
                answer=smoke["INLINE_ANSWER"],
                label="cloudflare-inline",
            ),
            smoke["complete_one_answer"](
                client,
                appendix,
                expected_placement="appendix",
                answer=smoke["APPENDIX_ANSWER"],
                label="cloudflare-appendix",
            ),
        ]
        smoke["assert_cross_owner_denied"](client, evidence)
        assert edge.get("/__smoke/running").json() is True
        before = {}
        for item in evidence:
            assignment = f"/api/v2/assignments/{item.assignment_id}"
            before[item.assignment_id] = client.request(
                "GET", f"{assignment}/source", expected_status=200, step="capture original source"
            ).body
            downloaded = client.request(
                "GET",
                f"{assignment}/exports/{item.export_id}/download",
                expected_status=200,
                step="capture synthetic PDF",
            ).body
            (OUTPUT / f"completed-{item.expected_placement}.pdf").write_bytes(downloaded)

        # A status RPC counts as Durable Object activity, so leave the object
        # alone before checking whether Wrangler stopped the idle container.
        time.sleep(45)
        observed_idle_sleep = edge.get("/__smoke/running").json() is False
        if not observed_idle_sleep:
            assert edge.post("/__smoke/stop").status_code == 204
            eventually_stopped(edge)
        assert edge.get("/health").status_code == 200
        assert edge.get("/__smoke/running").json() is False
        restored = CloudflareSmokeClient(
            BASE_URL, allow_http=True, owner_cookie=client.owner_cookie_value()
        )
        smoke["verify_persisted_flow"](restored, evidence, edge_health=True)
        smoke["assert_cross_owner_denied"](restored, evidence)
        for item in evidence:
            source = restored.request(
                "GET",
                f"/api/v2/assignments/{item.assignment_id}/source",
                expected_status=200,
                step="recheck original source",
            ).body
            assert source == before[item.assignment_id]
            export = restored.request(
                "GET",
                f"/api/v2/assignments/{item.assignment_id}/exports/{item.export_id}/download",
                expected_status=200,
                step="recheck exported PDF",
            ).body
            assert export == (OUTPUT / f"completed-{item.expected_placement}.pdf").read_bytes()
        assert edge.get("/__smoke/running").json() is True

    result = {
        "runtime": "local Wrangler, Docker Containers, and emulated R2",
        "cold_static_routes": "passed",
        "generation_race_and_stale_delete": "passed",
        "range_and_owner_isolation": "passed",
        "observed_idle_sleep": observed_idle_sleep,
        "observed_restart": "passed",
        "source_bytes_preserved": True,
        "export_bytes_preserved": True,
        "placements": sorted(item.expected_placement for item in evidence),
    }
    (OUTPUT / "result.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
