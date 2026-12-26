import asyncio
import contextlib
from types import SimpleNamespace

import httpx2
import pytest

from twiggy_agent.mcp_client import McpClientError, McpToolClient


class FakeHttpClient:
    def __init__(self) -> None:
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        self.closed = True
        return False


def make_http_factory(record: dict):
    def factory(*, headers, timeout):
        record["headers"] = headers
        record["timeout"] = timeout
        client = FakeHttpClient()
        record["http_client_instance"] = client
        return client

    return factory


def make_transport_factory(record: dict):
    @contextlib.asynccontextmanager
    async def factory(url, *, http_client=None, **kwargs):
        record["url"] = url
        record["transport_http_client"] = http_client
        try:
            yield (object(), object())
        finally:
            record["transport_closed"] = True

    return factory


class FakeSession:
    def __init__(self, read, write, *, read_timeout_seconds=None, tools=None, call_result=None, call_exc=None, list_exc=None, init_exc=None):
        self.read = read
        self.write = write
        self.read_timeout_seconds = read_timeout_seconds
        self.tools = tools or []
        self.call_result = call_result
        self.call_exc = call_exc
        self.list_exc = list_exc
        self.init_exc = init_exc
        self.calls = []
        self.initialized = False
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        self.closed = True
        return False

    async def initialize(self):
        if self.init_exc is not None:
            raise self.init_exc
        self.initialized = True

    async def list_tools(self):
        if self.list_exc is not None:
            raise self.list_exc
        return SimpleNamespace(tools=self.tools)

    async def call_tool(self, name, arguments=None, read_timeout_seconds=None):
        self.calls.append({"name": name, "arguments": arguments, "read_timeout_seconds": read_timeout_seconds})
        if self.call_exc is not None:
            raise self.call_exc
        return self.call_result


def make_session_factory(record: dict, *, tools=None, call_result=None, call_exc=None, list_exc=None, init_exc=None):
    def factory(read, write, read_timeout_seconds=None):
        session = FakeSession(
            read,
            write,
            read_timeout_seconds=read_timeout_seconds,
            tools=tools,
            call_result=call_result,
            call_exc=call_exc,
            list_exc=list_exc,
            init_exc=init_exc,
        )
        record["session"] = session
        return session

    return factory


def _tool(name: str, schema: dict, description: str = "") -> SimpleNamespace:
    return SimpleNamespace(name=name, description=description, input_schema=schema)


def _default_tools() -> list[SimpleNamespace]:
    return [
        _tool("view_cart", {"type": "object", "properties": {}, "required": []}, "View cart"),
        _tool(
            "add_to_cart",
            {
                "type": "object",
                "properties": {
                    "dish_id": {"type": "string", "pattern": "^D[0-9]{4,}$"},
                    "quantity": {"type": "integer", "minimum": 1, "maximum": 20},
                },
                "required": ["dish_id", "quantity"],
            },
            "Add to cart",
        ),
    ]


def _default_call_result() -> SimpleNamespace:
    return SimpleNamespace(
        is_error=False,
        structured_content={"ok": True},
        content=[SimpleNamespace(text='{"ok": true}')],
    )


def _client(record: dict, token: str = "token-123", **kwargs) -> McpToolClient:
    return McpToolClient(
        "http://mcp.test/mcp",
        token,
        connect_timeout_seconds=2.0,
        read_timeout_seconds=7.0,
        transport_factory=make_transport_factory(record),
        session_factory=make_session_factory(record, **kwargs),
        http_client_factory=make_http_factory(record),
    )


def test_requires_token_and_url():
    with pytest.raises(McpClientError) as exc:
        McpToolClient("", "token")
    assert exc.value.code == "CONFIG_ERROR"
    with pytest.raises(McpClientError) as exc:
        McpToolClient("http://mcp.test/mcp", "  ")
    assert exc.value.code == "AUTH_REQUIRED"


def test_initialization_discovery_headers_and_cleanup():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools) as client:
            infos = await client.list_tools()
            assert [info.name for info in infos] == ["view_cart", "add_to_cart"]
            assert infos[1].input_schema["required"] == ["dish_id", "quantity"]

    asyncio.run(run())

    assert record["headers"]["Authorization"] == "Bearer token-123"
    assert record["url"] == "http://mcp.test/mcp"
    session = record["session"]
    assert session.initialized is True
    assert session.closed is True
    assert record["transport_closed"] is True
    assert record["http_client_instance"].closed is True


def test_tool_invocation_returns_structured_result():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            result = await client.call_tool("view_cart", {})
            assert result.is_error is False
            assert result.structured == {"ok": True}
            assert result.content[0]["text"] == '{"ok": true}'
            add = await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 2})
            assert add.name == "add_to_cart"

    asyncio.run(run())

    calls = record["session"].calls
    assert calls[0]["name"] == "view_cart"
    assert calls[0]["arguments"] == {}
    assert calls[0]["read_timeout_seconds"] == 7.0
    assert calls[1]["name"] == "add_to_cart"
    assert calls[1]["arguments"] == {"dish_id": "D0001", "quantity": 2}


def test_argument_validation_and_unknown_tool():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools) as client:
            await client.list_tools()
            with pytest.raises(McpClientError) as missing:
                await client.call_tool("add_to_cart", {"dish_id": "D0001"})
            assert missing.value.code == "INVALID_ARGUMENTS"
            with pytest.raises(McpClientError) as bad_qty:
                await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": 0})
            assert bad_qty.value.code == "INVALID_ARGUMENTS"
            with pytest.raises(McpClientError) as unknown:
                await client.call_tool("not_a_tool", {})
            assert unknown.value.code == "UNKNOWN_TOOL"

    asyncio.run(run())
    assert record["session"].calls == []


def test_string_integer_coercion():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            # String numbers should be coerced to integers
            result = await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": "2"})
            assert result.is_error is False

    asyncio.run(run())
    calls = record["session"].calls
    assert calls[0]["arguments"]["quantity"] == 2  # Should be coerced to int
    assert isinstance(calls[0]["arguments"]["quantity"], int)


def test_string_number_coercion_for_float_fields():
    record: dict = {}
    tools = [
        _tool(
            "search_restaurants",
            {
                "type": "object",
                "properties": {
                    "city": {"type": "string"},
                    "max_price_inr": {"type": "number", "minimum": 0},
                },
                "required": [],
            },
            "Search restaurants",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            result = await client.call_tool("search_restaurants", {"city": "Pune", "max_price_inr": "10.5"})
            assert result.is_error is False

    asyncio.run(run())
    calls = record["session"].calls
    assert calls[0]["arguments"]["max_price_inr"] == 10.5
    assert isinstance(calls[0]["arguments"]["max_price_inr"], float)


def test_boolean_string_coercion_for_nullable_boolean_schema():
    record: dict = {}
    tools = [
        _tool(
            "search_restaurants",
            {
                "type": "object",
                "properties": {
                    "q": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None},
                    "veg_only": {
                        "anyOf": [{"type": "boolean"}, {"type": "null"}],
                        "default": None,
                    },
                    "jain_friendly": {"type": "boolean"},
                },
                "required": [],
            },
            "Search restaurants",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            result = await client.call_tool(
                "search_restaurants",
                {"q": "dosa", "veg_only": "true", "jain_friendly": "false"},
            )
            assert result.is_error is False

    asyncio.run(run())
    args = record["session"].calls[0]["arguments"]
    assert args == {"q": "dosa", "veg_only": True, "jain_friendly": False}
    assert isinstance(args["veg_only"], bool)
    assert isinstance(args["jain_friendly"], bool)


def test_boolean_optional_missing_and_explicit_false():
    record: dict = {}
    tools = [
        _tool(
            "search_restaurants",
            {
                "type": "object",
                "properties": {
                    "q": {"type": "string"},
                    "veg_only": {
                        "anyOf": [{"type": "boolean"}, {"type": "null"}],
                        "default": None,
                    },
                },
                "required": [],
            },
            "Search restaurants",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            await client.call_tool("search_restaurants", {"q": "dosa"})
            await client.call_tool("search_restaurants", {"q": "dosa", "veg_only": "false"})

    asyncio.run(run())
    calls = record["session"].calls
    assert calls[0]["arguments"] == {"q": "dosa"}
    assert calls[1]["arguments"] == {"q": "dosa", "veg_only": False}
    assert isinstance(calls[1]["arguments"]["veg_only"], bool)


def test_invalid_boolean_string_is_not_coerced():
    record: dict = {}
    tools = [
        _tool(
            "search_restaurants",
            {
                "type": "object",
                "properties": {
                    "veg_only": {
                        "anyOf": [{"type": "boolean"}, {"type": "null"}],
                        "default": None,
                    },
                },
                "required": [],
            },
            "Search restaurants",
        )
    ]

    async def run():
        async with _client(record, tools=tools) as client:
            await client.list_tools()
            with pytest.raises(McpClientError) as exc:
                await client.call_tool("search_restaurants", {"veg_only": "yes"})
            assert exc.value.code == "INVALID_ARGUMENTS"

    asyncio.run(run())
    assert record["session"].calls == []


def test_invalid_string_not_coerced():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools) as client:
            await client.list_tools()
            # Non-numeric strings should not be coerced and should fail validation
            with pytest.raises(McpClientError) as exc:
                await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": "abc"})
            assert exc.value.code == "INVALID_ARGUMENTS"

    asyncio.run(run())
    assert record["session"].calls == []


def test_numeric_bounds_still_enforced_after_coercion():
    record: dict = {}
    tools = _default_tools()

    async def run():
        async with _client(record, tools=tools) as client:
            await client.list_tools()
            # Even after coercion, bounds should be enforced
            with pytest.raises(McpClientError) as exc:
                await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": "25"})
            assert exc.value.code == "INVALID_ARGUMENTS"
            with pytest.raises(McpClientError) as exc:
                await client.call_tool("add_to_cart", {"dish_id": "D0001", "quantity": "0"})
            assert exc.value.code == "INVALID_ARGUMENTS"

    asyncio.run(run())
    assert record["session"].calls == []


def test_nullable_integer_coercion():
    record: dict = {}
    tools = [
        _tool(
            "test_tool",
            {
                "type": "object",
                "properties": {
                    "value": {"type": ["integer", "null"]},
                },
                "required": [],
            },
            "Test tool",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            result = await client.call_tool("test_tool", {"value": "42"})
            assert result.is_error is False

    asyncio.run(run())
    calls = record["session"].calls
    assert calls[0]["arguments"]["value"] == 42
    assert isinstance(calls[0]["arguments"]["value"], int)


def test_mixed_type_union_does_not_coerce():
    """Mixed-type unions like ['integer', 'string'] should NOT coerce strings to numbers."""
    record: dict = {}
    tools = [
        _tool(
            "test_tool",
            {
                "type": "object",
                "properties": {
                    "value": {"type": ["integer", "string"]},
                },
                "required": [],
            },
            "Test tool",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            # String "42" should remain a string, not be coerced to int
            result = await client.call_tool("test_tool", {"value": "42"})
            assert result.is_error is False

    asyncio.run(run())
    calls = record["session"].calls
    # Should remain string, not coerced to int
    assert calls[0]["arguments"]["value"] == "42"
    assert isinstance(calls[0]["arguments"]["value"], str)


def test_booleans_arrays_objects_not_coerced():
    """Non-string types should never be coerced."""
    record: dict = {}
    tools = [
        _tool(
            "test_tool",
            {
                "type": "object",
                "properties": {
                    "flag": {"type": "boolean"},
                    "items": {"type": "array", "items": {"type": "string"}},
                    "obj": {"type": "object"},
                },
                "required": [],
            },
            "Test tool",
        )
    ]

    async def run():
        async with _client(record, tools=tools, call_result=_default_call_result()) as client:
            await client.list_tools()
            result = await client.call_tool(
                "test_tool",
                {"flag": True, "items": ["a", "b"], "obj": {"key": "value"}}
            )
            assert result.is_error is False

    asyncio.run(run())
    calls = record["session"].calls
    assert calls[0]["arguments"]["flag"] is True
    assert calls[0]["arguments"]["items"] == ["a", "b"]
    assert calls[0]["arguments"]["obj"] == {"key": "value"}


def test_timeout_and_connection_errors_do_not_leak_token():
    for exc, code in (
        (httpx2.TimeoutException("boom"), "TIMEOUT"),
        (httpx2.ConnectError("boom"), "CONNECTION_ERROR"),
    ):
        record: dict = {}

        async def run():
            async with _client(record, tools=_default_tools(), call_exc=exc) as client:
                await client.list_tools()
                with pytest.raises(McpClientError) as ctx:
                    await client.call_tool("view_cart", {})
                assert ctx.value.code == code
                assert "token-123" not in str(ctx.value)

        asyncio.run(run())
        assert record["session"].closed is True
        assert record["transport_closed"] is True
        assert record["http_client_instance"].closed is True


def test_call_tool_before_list_tools_loads_schemas():
    record: dict = {}

    async def run():
        async with _client(record, tools=_default_tools(), call_result=_default_call_result()) as client:
            result = await client.call_tool("view_cart", {})
            assert result.is_error is False

    asyncio.run(run())
    assert record["session"].calls[0]["name"] == "view_cart"


def test_session_initialize_failure_closes_resources():
    record: dict = {}

    async def run():
        async with _client(record, tools=_default_tools(), init_exc=RuntimeError("init failed")):
            pass

    with pytest.raises(McpClientError) as ctx:
        asyncio.run(run())

    assert ctx.value.code == "MCP_ERROR"
    assert "token-123" not in str(ctx.value)
    session = record["session"]
    assert session.initialized is False
    assert session.closed is True
    assert record["transport_closed"] is True
    assert record["http_client_instance"].closed is True


def test_setup_connection_failure_closes_http_and_maps_error():
    record: dict = {}

    @contextlib.asynccontextmanager
    async def failing_transport(url, *, http_client=None, **kwargs):
        record["transport_attempted"] = True
        raise httpx2.ConnectError("boom")
        yield  # pragma: no cover - unreachable, keeps asynccontextmanager valid

    async def run():
        client = McpToolClient(
            "http://mcp.test/mcp",
            "token-123",
            connect_timeout_seconds=2.0,
            read_timeout_seconds=7.0,
            transport_factory=failing_transport,
            session_factory=make_session_factory(record, tools=_default_tools()),
            http_client_factory=make_http_factory(record),
        )
        async with client:
            pass

    with pytest.raises(McpClientError) as ctx:
        asyncio.run(run())

    assert ctx.value.code == "CONNECTION_ERROR"
    assert record["transport_attempted"] is True
    assert record["http_client_instance"].closed is True
    assert "token-123" not in str(ctx.value)


def test_setup_timeout_maps_to_timeout():
    record: dict = {}

    @contextlib.asynccontextmanager
    async def failing_transport(url, *, http_client=None, **kwargs):
        record["transport_attempted"] = True
        raise httpx2.TimeoutException("boom")
        yield  # pragma: no cover - unreachable, keeps asynccontextmanager valid

    async def run():
        client = McpToolClient(
            "http://mcp.test/mcp",
            "token-123",
            connect_timeout_seconds=2.0,
            read_timeout_seconds=7.0,
            transport_factory=failing_transport,
            session_factory=make_session_factory(record, tools=_default_tools()),
            http_client_factory=make_http_factory(record),
        )
        async with client:
            pass

    with pytest.raises(McpClientError) as ctx:
        asyncio.run(run())

    assert ctx.value.code == "TIMEOUT"
    assert record["transport_attempted"] is True
    assert record["http_client_instance"].closed is True
    assert "token-123" not in str(ctx.value)


def test_two_clients_independent_sessions_and_headers():
    record_a: dict = {}
    record_b: dict = {}

    async def run():
        async with _client(record_a, token="token-a", tools=_default_tools()) as client_a:
            await client_a.list_tools()
        async with _client(record_b, token="token-b", tools=_default_tools()) as client_b:
            await client_b.list_tools()

    asyncio.run(run())

    assert record_a["headers"]["Authorization"] == "Bearer token-a"
    assert record_b["headers"]["Authorization"] == "Bearer token-b"
    assert record_a["session"] is not record_b["session"]
    assert record_a["session"].closed is True
    assert record_b["session"].closed is True


def test_cancellation_during_initialize_closes_resources_and_resets_state():
    record: dict = {}
    cancel_exc = asyncio.CancelledError()

    async def run():
        client = _client(record, tools=_default_tools(), init_exc=cancel_exc)
        with pytest.raises(asyncio.CancelledError) as ctx:
            await client.__aenter__()
        assert ctx.value is cancel_exc
        assert client._stack is None
        assert client._session is None

    asyncio.run(run())

    session = record["session"]
    assert session.initialized is False
    assert session.closed is True
    assert record["transport_closed"] is True
    assert record["http_client_instance"].closed is True
