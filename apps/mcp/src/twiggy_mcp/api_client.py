from __future__ import annotations

from typing import Any

import httpx


class CommerceApiError(Exception):
    def __init__(
        self,
        *,
        status_code: int | None,
        code: str | None,
        message: str,
        details: Any | None = None,
    ) -> None:
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        super().__init__(message)

    def __str__(self) -> str:
        parts = ["Commerce API error"]
        if self.status_code is not None:
            parts.append(f"status={self.status_code}")
        if self.code:
            parts.append(f"code={self.code}")
        parts.append(self.message)
        return " ".join(parts)


class CommerceApiTransportError(CommerceApiError):
    def __init__(self, *, code: str, message: str) -> None:
        super().__init__(status_code=None, code=code, message=message)


class CommerceApiClient:
    def __init__(
        self,
        base_url: str,
        *,
        timeout_seconds: float = 10.0,
        connect_timeout_seconds: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        timeout = httpx.Timeout(
            timeout_seconds,
            connect=min(connect_timeout_seconds, timeout_seconds),
        )
        self._client = httpx.AsyncClient(
            base_url=self._base_url,
            timeout=timeout,
            transport=transport,
            headers={"Accept": "application/json"},
        )

    async def request(
        self,
        method: str,
        path: str,
        *,
        access_token: str,
        json: Any | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        if not access_token or not access_token.strip():
            raise ValueError("access_token is required")

        request_headers = dict(headers or {})
        for key in list(request_headers):
            if key.lower() == "authorization":
                del request_headers[key]
        request_headers["Authorization"] = f"Bearer {access_token}"

        try:
            response = await self._client.request(
                method,
                path,
                json=json,
                params=params,
                headers=request_headers,
            )
        except httpx.TimeoutException as exc:
            raise CommerceApiTransportError(
                code="TIMEOUT",
                message="Commerce API request timed out",
            ) from exc
        except httpx.TransportError as exc:
            raise CommerceApiTransportError(
                code="CONNECTION_ERROR",
                message="Commerce API connection failed",
            ) from exc

        return self._handle_response(response)

    async def get(
        self,
        path: str,
        *,
        access_token: str,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        return await self.request(
            "GET",
            path,
            access_token=access_token,
            params=params,
            headers=headers,
        )

    async def post(
        self,
        path: str,
        *,
        access_token: str,
        json: Any | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        return await self.request(
            "POST",
            path,
            access_token=access_token,
            json=json,
            params=params,
            headers=headers,
        )

    async def put(
        self,
        path: str,
        *,
        access_token: str,
        json: Any | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        return await self.request(
            "PUT",
            path,
            access_token=access_token,
            json=json,
            params=params,
            headers=headers,
        )

    async def patch(
        self,
        path: str,
        *,
        access_token: str,
        json: Any | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        return await self.request(
            "PATCH",
            path,
            access_token=access_token,
            json=json,
            params=params,
            headers=headers,
        )

    async def delete(
        self,
        path: str,
        *,
        access_token: str,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Any:
        return await self.request(
            "DELETE",
            path,
            access_token=access_token,
            params=params,
            headers=headers,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> "CommerceApiClient":
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.aclose()

    def _handle_response(self, response: httpx.Response) -> Any:
        status = response.status_code
        if 200 <= status < 300:
            if status == 204 or not response.content:
                return None
            try:
                return response.json()
            except ValueError as exc:
                raise CommerceApiError(
                    status_code=status,
                    code="INVALID_RESPONSE",
                    message="Commerce API returned a non-JSON response",
                ) from exc

        code: str | None = None
        message = f"Commerce API request failed with status {status}"
        details: Any | None = None
        try:
            body = response.json()
        except ValueError:
            body = None

        if isinstance(body, dict):
            raw_code = body.get("code")
            if isinstance(raw_code, str) and raw_code:
                code = raw_code
            raw_message = body.get("error") or body.get("message")
            if isinstance(raw_message, str) and raw_message:
                message = raw_message
            details = body
        elif response.text:
            message = response.text[:200]

        raise CommerceApiError(
            status_code=status,
            code=code,
            message=message,
            details=details,
        )
