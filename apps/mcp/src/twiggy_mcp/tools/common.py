from typing import Any

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.mcpserver.exceptions import ToolError

from twiggy_mcp.api_client import CommerceApiClient, CommerceApiError


def require_access_token() -> str:
    token = get_access_token()
    if token is None or not token.token:
        raise ToolError("Authentication required: missing bearer token")
    return token.token


def without_coordinates(address: Any) -> Any:
    if isinstance(address, dict):
        return {key: value for key, value in address.items() if key not in {"lat", "lng"}}
    return address


def tool_error(exc: CommerceApiError) -> ToolError:
    if exc.status_code is not None:
        code = exc.code or f"HTTP_{exc.status_code}"
        return ToolError(f"{code}: {exc.message}")
    return ToolError(f"{exc.code or 'API_ERROR'}: {exc.message}")


async def get_json(
    client: CommerceApiClient,
    path: str,
    *,
    access_token: str,
    params: dict[str, Any] | None = None,
) -> Any:
    try:
        return await client.get(path, access_token=access_token, params=params)
    except CommerceApiError as exc:
        raise tool_error(exc) from exc


async def post_json(
    client: CommerceApiClient,
    path: str,
    *,
    access_token: str,
    json: Any | None = None,
) -> Any:
    try:
        return await client.post(path, access_token=access_token, json=json)
    except CommerceApiError as exc:
        raise tool_error(exc) from exc


async def patch_json(
    client: CommerceApiClient,
    path: str,
    *,
    access_token: str,
    json: Any | None = None,
) -> Any:
    try:
        return await client.patch(path, access_token=access_token, json=json)
    except CommerceApiError as exc:
        raise tool_error(exc) from exc


async def delete_json(
    client: CommerceApiClient,
    path: str,
    *,
    access_token: str,
) -> Any:
    try:
        return await client.delete(path, access_token=access_token)
    except CommerceApiError as exc:
        raise tool_error(exc) from exc
