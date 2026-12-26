from __future__ import annotations

import contextlib
import logging
from dataclasses import dataclass
from typing import Any, Callable

import httpx2
import jsonschema
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client


_LOGGER = logging.getLogger(__name__)


def _expects_boolean(schema: Any) -> bool:
    if not isinstance(schema, dict):
        return False
    schema_type = schema.get("type")
    if schema_type == "boolean":
        return True
    if isinstance(schema_type, list):
        non_null = [item for item in schema_type if item != "null"]
        return len(non_null) == 1 and non_null[0] == "boolean" and "null" in schema_type
    for key in ("anyOf", "oneOf"):
        variants = schema.get(key)
        if not isinstance(variants, list):
            continue
        non_null = [
            variant
            for variant in variants
            if isinstance(variant, dict) and variant.get("type") != "null"
        ]
        has_null = any(isinstance(variant, dict) and variant.get("type") == "null" for variant in variants)
        if has_null and len(non_null) == 1 and non_null[0].get("type") == "boolean":
            return True
    return False


class McpClientError(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        self.message = message
        super().__init__(f"{code}: {message}")


@dataclass(frozen=True)
class ToolInfo:
    name: str
    description: str
    input_schema: dict[str, Any]


@dataclass(frozen=True)
class ToolCallResult:
    name: str
    is_error: bool
    content: list[dict[str, Any]]
    structured: Any | None
    raw: Any | None


class McpToolClient:
    """Per-user authenticated MCP client for the Twiggy Genie Streamable HTTP server.

    A new instance must be created per user token. Sessions are never shared across
    users and the bearer token is never logged or included in error messages.
    """

    def __init__(
        self,
        server_url: str,
        access_token: str,
        *,
        connect_timeout_seconds: float = 5.0,
        read_timeout_seconds: float = 30.0,
        transport_factory: Callable[..., Any] | None = None,
        session_factory: Callable[..., Any] | None = None,
        http_client_factory: Callable[..., Any] | None = None,
    ) -> None:
        if not server_url or not server_url.strip():
            raise McpClientError("CONFIG_ERROR", "MCP server URL is required")
        if not access_token or not access_token.strip():
            raise McpClientError("AUTH_REQUIRED", "A user bearer token is required")
        self._server_url = server_url
        self._access_token = access_token
        self._connect_timeout_seconds = connect_timeout_seconds
        self._read_timeout_seconds = read_timeout_seconds
        self._transport_factory = transport_factory or streamable_http_client
        self._session_factory = session_factory or ClientSession
        self._http_client_factory = http_client_factory or self._default_http_client
        self._stack: contextlib.AsyncExitStack | None = None
        self._session: Any | None = None
        self._schemas: dict[str, dict[str, Any]] = {}

    @staticmethod
    def _default_http_client(*, headers: dict[str, str], timeout: Any) -> Any:
        return httpx2.AsyncClient(headers=headers, timeout=timeout)

    async def __aenter__(self) -> "McpToolClient":
        self._stack = contextlib.AsyncExitStack()
        try:
            timeout = httpx2.Timeout(
                connect=self._connect_timeout_seconds,
                read=self._read_timeout_seconds,
                write=self._read_timeout_seconds,
                pool=self._connect_timeout_seconds,
            )
            headers = {"Authorization": f"Bearer {self._access_token}"}
            http_client = self._http_client_factory(headers=headers, timeout=timeout)
            await self._stack.enter_async_context(http_client)

            streams = await self._stack.enter_async_context(
                self._transport_factory(self._server_url, http_client=http_client)
            )
            read_stream, write_stream = streams

            session = self._session_factory(
                read_stream,
                write_stream,
                read_timeout_seconds=self._read_timeout_seconds,
            )
            await self._stack.enter_async_context(session)
            await session.initialize()
            self._session = session
            return self
        except BaseException as exc:
            stack = self._stack
            self._stack = None
            self._session = None
            if stack is not None:
                try:
                    await stack.aclose()
                except BaseException:
                    pass
            if isinstance(exc, Exception):
                raise self._map_error(exc) from exc
            raise

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        stack = self._stack
        self._stack = None
        self._session = None
        if stack is not None:
            await stack.aclose()

    def _require_session(self) -> Any:
        if self._session is None:
            raise McpClientError("NOT_CONNECTED", "MCP client is not connected")
        return self._session

    async def list_tools(self) -> list[ToolInfo]:
        session = self._require_session()
        try:
            result = await session.list_tools()
        except Exception as exc:  # pragma: no cover - exercised via integration
            raise self._map_error(exc) from exc
        tools: list[ToolInfo] = []
        for tool in getattr(result, "tools", []) or []:
            schema = getattr(tool, "input_schema", None)
            if schema is None:
                schema = getattr(tool, "inputSchema", None)
            if not isinstance(schema, dict):
                schema = {}
            tools.append(
                ToolInfo(
                    name=str(getattr(tool, "name", "")),
                    description=str(getattr(tool, "description", "") or ""),
                    input_schema=schema,
                )
            )
        self._schemas = {tool.name: tool.input_schema for tool in tools if tool.name}
        return tools

    async def _ensure_schemas(self) -> None:
        if not self._schemas:
            await self.list_tools()

    def _coerce_arguments(self, schema: dict[str, Any], arguments: dict[str, Any]) -> dict[str, Any]:
        """Coerce string numbers to integers/floats based on schema type.

        Only coerces when the schema EXCLUSIVELY allows numeric types.
        Does NOT coerce for mixed-type unions like ["integer", "string"].
        """
        if not isinstance(schema, dict) or "properties" not in schema:
            return arguments

        properties = schema["properties"]
        coerced = dict(arguments)

        for key, value in arguments.items():
            if key not in properties or not isinstance(value, str):
                continue

            prop_schema = properties[key]
            prop_type = prop_schema.get("type")

            # Handle nullable types (e.g., ["integer", "null"])
            if isinstance(prop_type, list):
                non_null = [t for t in prop_type if t != "null"]
                # If there are multiple non-null types (e.g., ["integer", "string"]), do NOT coerce
                if len(non_null) != 1:
                    continue
                prop_type = non_null[0]

            # Only coerce if type is exclusively integer or number
            if prop_type == "integer":
                try:
                    coerced[key] = int(value)
                except ValueError:
                    pass  # Keep original if conversion fails
            elif prop_type == "number":
                try:
                    coerced[key] = float(value)
                except ValueError:
                    pass  # Keep original if conversion fails
            elif _expects_boolean(prop_schema):
                lowered = value.strip().lower()
                if lowered == "true":
                    coerced[key] = True
                elif lowered == "false":
                    coerced[key] = False

        return coerced

    def _validate_arguments(self, name: str, schema: dict[str, Any], arguments: dict[str, Any]) -> None:
        coerced = self._coerce_arguments(schema, arguments)
        try:
            jsonschema.validate(instance=coerced, schema=schema)
        except jsonschema.ValidationError as exc:
            arg_path = ".".join(str(part) for part in exc.absolute_path) or "<root>"
            arg_types = {key: type(value).__name__ for key, value in coerced.items()}
            _LOGGER.debug(
                "agent mcp_client argument validation failed: tool=%s path=%s error=%s arg_types=%s",
                name,
                arg_path,
                exc.message,
                arg_types,
            )
            raise McpClientError("INVALID_ARGUMENTS", f"{name}: {exc.message}") from exc
        except jsonschema.SchemaError as exc:  # pragma: no cover - defensive
            raise McpClientError("INVALID_SCHEMA", f"{name}: {exc.message}") from exc
        # Update arguments with coerced values for the actual tool call
        arguments.clear()
        arguments.update(coerced)

    async def call_tool(self, name: str, arguments: dict[str, Any] | None = None) -> ToolCallResult:
        if not isinstance(name, str) or not name.strip():
            raise McpClientError("INVALID_ARGUMENTS", "tool name must be a non-empty string")
        name = name.strip()
        if arguments is None:
            arguments = {}
        if not isinstance(arguments, dict):
            raise McpClientError("INVALID_ARGUMENTS", "tool arguments must be an object")

        await self._ensure_schemas()
        schema = self._schemas.get(name)
        if schema is None:
            raise McpClientError("UNKNOWN_TOOL", f"Tool '{name}' is not registered")
        self._validate_arguments(name, schema, arguments)

        session = self._require_session()
        try:
            result = await session.call_tool(
                name,
                arguments=arguments,
                read_timeout_seconds=self._read_timeout_seconds,
            )
        except McpClientError:
            raise
        except Exception as exc:
            raise self._map_error(exc) from exc
        return self._to_result(name, result)

    @staticmethod
    def _map_error(exc: Exception) -> McpClientError:
        if isinstance(exc, (httpx2.TimeoutException, TimeoutError)):
            return McpClientError("TIMEOUT", "MCP request timed out")
        if isinstance(exc, (httpx2.ConnectError, httpx2.NetworkError, httpx2.TransportError)):
            return McpClientError("CONNECTION_ERROR", "MCP connection failed")
        return McpClientError("MCP_ERROR", f"MCP call failed: {type(exc).__name__}")

    @staticmethod
    def _content_item_to_dict(item: Any) -> dict[str, Any]:
        if hasattr(item, "model_dump"):
            try:
                return item.model_dump(mode="json")
            except Exception:  # pragma: no cover - defensive
                pass
        if hasattr(item, "text"):
            return {"type": "text", "text": item.text}
        if hasattr(item, "data"):
            return {"type": "blob", "data": item.data}
        return {"type": "unknown", "value": str(item)}

    @classmethod
    def _to_result(cls, name: str, result: Any) -> ToolCallResult:
        content = [
            cls._content_item_to_dict(item)
            for item in (getattr(result, "content", None) or [])
        ]
        return ToolCallResult(
            name=name,
            is_error=bool(getattr(result, "is_error", False)),
            content=content,
            structured=getattr(result, "structured_content", None),
            raw=result,
        )
