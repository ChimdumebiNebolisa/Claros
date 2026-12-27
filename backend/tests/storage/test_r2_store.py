"""Exercise the private R2 bridge without contacting a Worker or bucket."""

from __future__ import annotations

import hashlib
import secrets

import httpx
import pytest

from backend.config import Settings
from backend.service import build_assignment_service
from backend.storage import (
    GenerationConflict,
    InvalidObjectKey,
    ObjectAlreadyExists,
    ObjectIntegrityError,
    ObjectNotFound,
    R2ObjectStore,
    RangeNotSatisfiable,
    StorageError,
    parse_byte_range,
)

_KEY = "assignments/synthetic/source/original.pdf"
_PDF = b"%PDF-synthetic"
_TYPE = "application/pdf"
_GENERATION = 2**127 + 1
_METADATA = {
    "X-Claros-Generation": str(_GENERATION),
    "X-Claros-Object-Size": str(len(_PDF)),
    "X-Claros-Content-Type": _TYPE,
    "X-Claros-SHA256": hashlib.sha256(_PDF).hexdigest(),
}
_BRIDGE = "http://claros-storage.internal"


def test_production_r2_wiring_uses_secure_cookies_without_a_gcs_bucket() -> None:
    settings = Settings(
        environment="production",
        storage_backend="r2",
        public_origin="https://claros.example",
        cookie_secret=secrets.token_hex(32),
        review_token_secret=secrets.token_hex(32),
    )
    assert settings.secure_cookie
    assert isinstance(build_assignment_service(settings).store, R2ObjectStore)


def test_r2_preserves_128_bit_generation_on_conditional_writes_and_deletes() -> None:
    def bridge(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/object"
        assert request.url.params["key"] == _KEY
        if request.method == "DELETE":
            assert request.headers["X-Claros-Generation"] == str(_GENERATION + 1)
            return httpx.Response(204)
        assert request.method == "PUT"
        assert request.content == _PDF
        assert request.headers["X-Claros-SHA256"] == _METADATA["X-Claros-SHA256"]
        if "If-None-Match" in request.headers:
            assert request.headers["If-None-Match"] == "*"
            assert "X-Claros-Generation" not in request.headers
            return httpx.Response(201, headers=_METADATA)
        assert request.headers["X-Claros-Generation"] == str(_GENERATION)
        return httpx.Response(
            201, headers={**_METADATA, "X-Claros-Generation": str(_GENERATION + 1)}
        )

    with httpx.Client(base_url=_BRIDGE, transport=httpx.MockTransport(bridge)) as client:
        store = R2ObjectStore(client=client)
        original = store.create(_KEY, _PDF, content_type=_TYPE)
        updated = store.compare_and_swap(_KEY, original.generation, _PDF, content_type=_TYPE)
        store.delete(_KEY, expected_generation=updated.generation)


def test_r2_checks_full_and_partial_read_metadata() -> None:
    requested = parse_byte_range("bytes=2-6", len(_PDF))

    def bridge(request: httpx.Request) -> httpx.Response:
        if "Range" not in request.headers:
            return httpx.Response(200, headers=_METADATA, content=_PDF)
        assert request.headers["Range"] == "bytes=2-6"
        headers = {**_METADATA, "Content-Range": requested.content_range}
        return httpx.Response(206, headers=headers, content=_PDF[2:7])

    with httpx.Client(base_url=_BRIDGE, transport=httpx.MockTransport(bridge)) as client:
        store = R2ObjectStore(client=client)
        stored = store.read(_KEY)
        part = store.read_range(_KEY, requested)
        assert stored.data == _PDF
        assert part.data == _PDF[2:7]
        assert part.metadata == stored.metadata
        assert part.metadata.generation == _GENERATION


@pytest.mark.parametrize(
    "changes",
    [
        {"X-Claros-Generation": "01"},
        {"X-Claros-Generation": str(2**128)},
        {"X-Claros-Object-Size": "+14"},
        {"X-Claros-SHA256": "0" * 64},
    ],
)
def test_r2_rejects_inconsistent_or_noncanonical_metadata(changes: dict[str, str]) -> None:
    def bridge(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, headers={**_METADATA, **changes}, content=_PDF)

    with (
        httpx.Client(base_url=_BRIDGE, transport=httpx.MockTransport(bridge)) as client,
        pytest.raises(ObjectIntegrityError),
    ):
        R2ObjectStore(client=client).read(_KEY)


def test_r2_limits_keys_and_maps_worker_failures() -> None:
    codes = iter([412, 412, 404, 416, 503])

    def bridge(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(next(codes))

    with httpx.Client(base_url=_BRIDGE, transport=httpx.MockTransport(bridge)) as client:
        store = R2ObjectStore(client=client)
        with pytest.raises(InvalidObjectKey):
            store.read("outside/assignment.pdf")
        with pytest.raises(ObjectAlreadyExists):
            store.create(_KEY, _PDF, content_type=_TYPE)
        with pytest.raises(GenerationConflict):
            store.compare_and_swap(_KEY, _GENERATION, _PDF, content_type=_TYPE)
        with pytest.raises(ObjectNotFound):
            store.read(_KEY)
        with pytest.raises(RangeNotSatisfiable):
            store.read_range(_KEY, parse_byte_range("bytes=1-2", len(_PDF)))
        with pytest.raises(StorageError):
            store.read(_KEY)
