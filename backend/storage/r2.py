"""R2 object storage through the private Cloudflare container egress binding."""

from __future__ import annotations

import hashlib
import hmac
import re

import httpx

from backend.storage.base import ObjectMetadata, StoredObject, StoredObjectRange
from backend.storage.errors import (
    GenerationConflict,
    InvalidObjectKey,
    ObjectAlreadyExists,
    ObjectIntegrityError,
    ObjectNotFound,
    RangeNotSatisfiable,
    StorageError,
)
from backend.storage.keys import validate_object_key
from backend.storage.ranges import ByteRange

_MAX_OBJECT_BYTES = 64 * 1024 * 1024


class R2ObjectStore:
    def __init__(self, *, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(
            base_url="http://claros-storage.internal",
            timeout=httpx.Timeout(20, connect=3),
            trust_env=False,
        )

    def create(self, key: str, data: bytes, *, content_type: str) -> ObjectMetadata:
        return self._write(key, data, content_type, {"If-None-Match": "*"})

    def compare_and_swap(
        self, key: str, expected_generation: int, data: bytes, *, content_type: str
    ) -> ObjectMetadata:
        return self._write(key, data, content_type, _generation_header(expected_generation))

    def delete(self, key: str, *, expected_generation: int) -> None:
        self._request("DELETE", key, headers=_generation_header(expected_generation), status=204)

    def read(self, key: str) -> StoredObject:
        response = self._request("GET", key, status=200)
        metadata = _metadata(key, response.headers)
        if len(response.content) != metadata.size or not hmac.compare_digest(
            _sha256(response.content), metadata.sha256
        ):
            raise ObjectIntegrityError("R2 object integrity check failed")
        return StoredObject(metadata, response.content)

    def read_range(self, key: str, byte_range: ByteRange) -> StoredObjectRange:
        if not 0 <= byte_range.start <= byte_range.end < byte_range.total_size:
            raise RangeNotSatisfiable("the byte range is invalid")
        response = self._request(
            "GET",
            key,
            headers={"Range": f"bytes={byte_range.start}-{byte_range.end}"},
            status=206,
        )
        metadata = _metadata(key, response.headers)
        if (
            metadata.size != byte_range.total_size
            or response.headers.get("Content-Range") != byte_range.content_range
            or len(response.content) != byte_range.length
        ):
            raise ObjectIntegrityError("R2 range does not match the requested object")
        return StoredObjectRange(metadata, byte_range, response.content)

    def _write(
        self, key: str, data: bytes, content_type: str, precondition: dict[str, str]
    ) -> ObjectMetadata:
        if not isinstance(data, bytes) or len(data) > _MAX_OBJECT_BYTES:
            raise ValueError("R2 payload must be bytes within the object size limit")
        if not _valid_content_type(content_type):
            raise ValueError("invalid content type")
        digest = _sha256(data)
        try:
            response = self._request(
                "PUT",
                key,
                status=201,
                headers={
                    **precondition,
                    "Content-Type": content_type,
                    "X-Claros-SHA256": digest,
                },
                content=data,
            )
        except GenerationConflict as error:
            if "If-None-Match" in precondition:
                raise ObjectAlreadyExists("the immutable object already exists") from error
            raise
        metadata = _metadata(key, response.headers)
        if (
            metadata.size != len(data)
            or metadata.content_type != content_type
            or not hmac.compare_digest(metadata.sha256, digest)
        ):
            raise ObjectIntegrityError("R2 write metadata does not match the object")
        return metadata

    def _request(
        self,
        method: str,
        key: str,
        *,
        status: int,
        headers: dict[str, str] | None = None,
        content: bytes | None = None,
    ) -> httpx.Response:
        safe_key = validate_object_key(key)
        if not safe_key.startswith("assignments/") and safe_key != "billing/speech.json":
            raise InvalidObjectKey("R2 requires an allowed private object key")
        try:
            response = self._client.request(
                method, "/object", params={"key": safe_key}, headers=headers, content=content
            )
        except httpx.TimeoutException as error:
            raise TimeoutError("R2 operation timed out") from error
        except httpx.HTTPError as error:
            raise StorageError("R2 transport is unavailable") from error
        if response.status_code == status:
            return response
        if response.status_code == 404:
            raise ObjectNotFound("the object does not exist")
        if response.status_code == 412:
            raise GenerationConflict("the object generation changed")
        if response.status_code == 416:
            raise RangeNotSatisfiable("the byte range is invalid")
        raise StorageError("R2 operation failed")


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _valid_content_type(value: str) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[\x20-\x7e]{1,128}", value))


def _generation_header(generation: int) -> dict[str, str]:
    if type(generation) is not int or not 0 < generation < 2**128:
        raise ValueError("expected generation must be a positive R2 generation")
    return {"X-Claros-Generation": str(generation)}


def _metadata(key: str, headers: httpx.Headers) -> ObjectMetadata:
    try:
        generation = int(headers["X-Claros-Generation"])
        size = int(headers["X-Claros-Object-Size"])
        content_type = headers["X-Claros-Content-Type"]
        digest = headers["X-Claros-SHA256"]
    except (KeyError, ValueError) as error:
        raise ObjectIntegrityError("R2 object metadata is missing") from error
    if (
        not 0 < generation < 2**128
        or str(generation) != headers["X-Claros-Generation"]
        or not 0 <= size <= _MAX_OBJECT_BYTES
        or str(size) != headers["X-Claros-Object-Size"]
        or not _valid_content_type(content_type)
        or not re.fullmatch(r"[0-9a-f]{64}", digest)
    ):
        raise ObjectIntegrityError("R2 object metadata is invalid")
    return ObjectMetadata(key, generation, size, content_type, digest)
