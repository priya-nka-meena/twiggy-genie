from __future__ import annotations

import uuid
from typing import Any, Callable

import httpx2


class ConversationClientError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int | None = None) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(f"{code}: {message}")


class ConversationClient:
    """Small async client for the Express conversation persistence API.

    The bearer token is only used for the Authorization header and is never
    logged or included in error messages.
    """

    def __init__(
        self,
        base_url: str,
        access_token: str,
        *,
        connect_timeout_seconds: float = 5.0,
        read_timeout_seconds: float = 30.0,
        client_factory: Callable[..., Any] | None = None,
    ) -> None:
        if not base_url or not base_url.strip():
            raise ConversationClientError("CONFIG_ERROR", "API base URL is required")
        if not access_token or not access_token.strip():
            raise ConversationClientError("AUTH_REQUIRED", "A user bearer token is required")
        self._base_url = base_url.strip().rstrip("/")
        self._headers = {"Authorization": f"Bearer {access_token}"}
        self._timeout = httpx2.Timeout(
            connect=connect_timeout_seconds,
            read=read_timeout_seconds,
            write=read_timeout_seconds,
            pool=connect_timeout_seconds,
        )
        self._client_factory = client_factory or self._default_client

    @staticmethod
    def _default_client(*, headers: dict[str, str], timeout: Any) -> Any:
        return httpx2.AsyncClient(headers=headers, timeout=timeout)

    @staticmethod
    def _require_conversation_id(conversation_id: str) -> str:
        if not isinstance(conversation_id, str) or not conversation_id.strip():
            raise ConversationClientError("INVALID_ARGUMENTS", "conversation_id must be a non-empty string")
        candidate = conversation_id.strip()
        try:
            uuid.UUID(candidate)
        except ValueError as exc:
            raise ConversationClientError("INVALID_ARGUMENTS", "conversation_id must be a UUID") from exc
        return candidate

    async def _request(self, method: str, path: str, *, json_body: dict[str, Any] | None = None) -> dict[str, Any]:
        url = f"{self._base_url}{path}"
        try:
            async with self._client_factory(headers=self._headers, timeout=self._timeout) as client:
                response = await client.request(method, url, json=json_body)
        except ConversationClientError:
            raise
        except (httpx2.TimeoutException, TimeoutError) as exc:
            raise ConversationClientError("TIMEOUT", "Conversation API request timed out") from exc
        except (httpx2.ConnectError, httpx2.NetworkError, httpx2.TransportError) as exc:
            raise ConversationClientError("CONNECTION_ERROR", "Conversation API connection failed") from exc
        except Exception as exc:
            raise ConversationClientError(
                "CONVERSATION_API_ERROR",
                f"Conversation API request failed: {type(exc).__name__}",
            ) from exc
        return self._parse_response(response)

    @staticmethod
    def _parse_response(response: Any) -> dict[str, Any]:
        status_code = getattr(response, "status_code", 200)
        try:
            data = response.json()
        except Exception:
            data = None

        if not isinstance(status_code, int) or status_code < 200 or status_code >= 300:
            code = "CONVERSATION_API_ERROR"
            message = f"Conversation API request failed with status {status_code}"
            if isinstance(data, dict):
                api_code = data.get("code")
                if isinstance(api_code, str) and api_code:
                    code = api_code
                api_message = data.get("error") or data.get("message")
                if isinstance(api_message, str) and api_message:
                    message = api_message
            raise ConversationClientError(code, message, status_code=status_code)

        if not isinstance(data, dict):
            raise ConversationClientError("INVALID_RESPONSE", "Conversation API returned an invalid response")
        return data

    @staticmethod
    def _require_conversation_payload(data: dict[str, Any]) -> dict[str, Any]:
        conversation = data.get("conversation")
        messages = data.get("messages")
        if not isinstance(conversation, dict) or not isinstance(messages, list):
            raise ConversationClientError("INVALID_RESPONSE", "Conversation API returned an invalid response")
        return data

    async def create_conversation(self, title: str | None = None) -> dict[str, Any]:
        if title is None:
            body: dict[str, Any] = {}
        elif isinstance(title, str) and title.strip():
            body = {"title": title.strip()}
        else:
            raise ConversationClientError("INVALID_ARGUMENTS", "title must be a non-empty string when provided")

        data = await self._request("POST", "/api/conversations", json_body=body)
        conversation = data.get("conversation")
        if not isinstance(conversation, dict):
            raise ConversationClientError("INVALID_RESPONSE", "Conversation API returned an invalid response")
        return conversation

    async def get_conversation(self, conversation_id: str) -> dict[str, Any]:
        conversation_id = self._require_conversation_id(conversation_id)
        data = await self._request("GET", f"/api/conversations/{conversation_id}")
        return self._require_conversation_payload(data)

    async def append_messages(self, conversation_id: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
        conversation_id = self._require_conversation_id(conversation_id)
        if not isinstance(messages, list) or not messages:
            raise ConversationClientError("INVALID_ARGUMENTS", "messages must be a non-empty list")
        if any(not isinstance(message, dict) for message in messages):
            raise ConversationClientError("INVALID_ARGUMENTS", "each message payload must be an object")

        data = await self._request(
            "POST",
            f"/api/conversations/{conversation_id}/messages",
            json_body={"messages": messages},
        )
        return self._require_conversation_payload(data)
