"""OpenAI implementation of the narrow Realtime credential provider protocol."""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from openai import APIConnectionError, APIStatusError, APITimeoutError, AsyncOpenAI
from pydantic import SecretStr

from backend.realtime.credentials import ClientSecretRequest
from backend.realtime.errors import ProviderRequestError


class OpenAIRealtimeCredentialProvider:
    """Mint ephemeral credentials without returning or logging the standard API key."""

    def __init__(
        self,
        *,
        api_key: SecretStr | str | None = None,
        client: Any | None = None,
    ) -> None:
        if client is None:
            secret = api_key.get_secret_value() if isinstance(api_key, SecretStr) else api_key
            if not isinstance(secret, str) or not secret:
                raise ValueError("an OpenAI API key is required")
            client = AsyncOpenAI(
                api_key=secret, base_url="https://api.openai.com/v1", max_retries=0
            )
        self._client = client

    async def create_client_secret(
        self,
        request: ClientSecretRequest,
        *,
        safety_identifier: str,
        timeout_seconds: float,
    ) -> Mapping[str, Any]:
        if logging.getLogger("openai._base_client").isEnabledFor(logging.DEBUG):
            raise ProviderRequestError("unavailable")
        payload = request.model_dump(mode="json")
        try:
            response = await self._client.realtime.client_secrets.create(
                expires_after=payload["expires_after"],
                session=payload["session"],
                extra_headers={"OpenAI-Safety-Identifier": safety_identifier},
                timeout=timeout_seconds,
            )
        except APITimeoutError as error:
            raise ProviderRequestError("timeout") from error
        except APIConnectionError as error:
            raise ProviderRequestError("unavailable") from error
        except APIStatusError as error:
            kind = (
                "unavailable"
                if error.status_code == 429 or error.status_code >= 500
                else "rejected"
            )
            raise ProviderRequestError(kind) from error
        # Keep the exact supplied fields, including unknown capabilities. Dropping
        # fields (or manufacturing a missing null) would bypass the issuer's check.
        return response.model_dump(mode="json", exclude_unset=True)
