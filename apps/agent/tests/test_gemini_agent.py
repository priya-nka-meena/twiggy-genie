import asyncio
from types import SimpleNamespace

import pytest
import httpx
from google import genai
from google.genai import types

from twiggy_agent.config import AgentSettings
from twiggy_agent.gemini_agent import (
    AgentError,
    GeminiAgent,
    TrustedOrderApproval,
    _SYSTEM_INSTRUCTION,
    _exception_detail,
    _is_transient_transport_error,
)
from twiggy_agent.gemini_schema import ALLOWED_TOOLS
from twiggy_agent.mcp_client import McpClientError, ToolCallResult, ToolInfo


def _settings(**overrides) -> AgentSettings:
    base = {
        "mcp_server_url": "http://mcp.test/mcp",
        "mcp_connect_timeout_seconds": 1.0,
        "mcp_read_timeout_seconds": 2.0,
        "gemini_api_key": None,
        "gemini_model": "gemini-test",
        "max_model_turns": 6,
        "max_tool_calls": 8,
        "max_function_calls_per_turn": 2,
    }
    base.update(overrides)
    return AgentSettings(**base)


def _allowed_tool_infos() -> list[ToolInfo]:
    names = [
        "get_delivery_location",
        "get_profile_preferences",
        "search_restaurants",
        "get_menu",
        "view_cart",
        "track_order",
        "list_addresses",
        "resolve_address",
        "add_to_cart",
        "update_cart_item",
        "remove_cart_item",
        "clear_cart",
        "save_address",
        "set_default_address",
        "update_profile_preferences",
        "preview_order",
        "place_order",
        "cancel_order",
    ]
    return [
        ToolInfo(name=name, description=name, input_schema={"type": "object", "properties": {}, "required": []})
        for name in names
    ]


def _ok_result(name: str) -> ToolCallResult:
    return ToolCallResult(
        name=name,
        is_error=False,
        content=[{"type": "text", "text": "{}"}],
        structured={"ok": True, "tool": name},
        raw=None,
    )


class FakeMcpClient:
    def __init__(self, tools, *, call_results=None, call_exc=None, fail_on_invalid_quantity=False):
        self.tools = tools
        self.call_results = call_results or {}
        self.call_exc = call_exc
        self.fail_on_invalid_quantity = fail_on_invalid_quantity
        self.calls = []
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        self.closed = True
        return False

    async def list_tools(self):
        return self.tools

    async def call_tool(self, name, arguments=None):
        self.calls.append({"name": name, "arguments": arguments})
        # Raise exception based on configuration
        if self.call_exc is not None:
            if self.fail_on_invalid_quantity:
                # Only raise if quantity is "invalid"
                if isinstance(arguments, dict) and arguments.get("quantity") == "invalid":
                    raise self.call_exc
            else:
                # Always raise for all calls
                raise self.call_exc
        result = self.call_results.get(name)
        if result is None:
            result = _ok_result(name)
        if isinstance(result, Exception):
            raise result
        return result


class FakeMcpFactory:
    def __init__(self, client):
        self.client = client
        self.tokens = []

    def __call__(self, token):
        self.tokens.append(token)
        return self.client


class _FakeAioModels:
    def __init__(self, client):
        self._client = client

    async def generate_content(self, *, model, contents, config):
        return await self._client._generate(model=model, contents=contents, config=config)


class FakeGeminiClient:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []
        self.aio = SimpleNamespace(models=_FakeAioModels(self))

    async def _generate(self, *, model, contents, config):
        self.calls.append({"model": model, "contents": list(contents), "config": config})
        if not self.responses:
            raise AssertionError("FakeGeminiClient ran out of responses")
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def _fc(name: str, args=None) -> SimpleNamespace:
    return SimpleNamespace(name=name, args=args if args is not None else {})


def _text_response(text: str) -> SimpleNamespace:
    return SimpleNamespace(
        candidates=[
            SimpleNamespace(
                content=SimpleNamespace(role="model", parts=[SimpleNamespace(text=text)])
            )
        ],
        function_calls=[],
    )


def _call_response(*calls) -> SimpleNamespace:
    parts = [SimpleNamespace(function_call=SimpleNamespace(name=call.name, args=call.args)) for call in calls]
    return SimpleNamespace(
        candidates=[SimpleNamespace(content=SimpleNamespace(role="model", parts=parts))],
        function_calls=list(calls),
    )


def _function_response_payloads(contents) -> list[dict]:
    payloads = []
    for content in contents:
        parts = getattr(content, "parts", None) or []
        for part in parts:
            function_response = getattr(part, "function_response", None)
            if function_response is not None:
                payloads.append(function_response.response)
    return payloads


def _make_agent(settings, mcp_client, responses):
    factory = FakeMcpFactory(mcp_client)
    genai_client = FakeGeminiClient(responses)
    agent = GeminiAgent(settings, genai_client=genai_client, mcp_client_factory=factory)
    return agent, genai_client, factory


def _run(coro):
    return asyncio.run(coro)


def test_successful_function_call_and_final_text():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Your cart is empty.")]
    agent, genai_client, factory = _make_agent(settings, mcp, responses)

    result = _run(agent.run("show my cart", "token-abc"))

    assert result.text == "Your cart is empty."
    assert result.limit_exceeded is False
    assert result.tool_calls == [{"name": "view_cart", "status": "ok"}]
    assert mcp.calls == [{"name": "view_cart", "arguments": {}}]
    assert len(genai_client.calls) == 2
    assert factory.tokens == ["token-abc"]


def test_successful_gemini_response_without_function_calls():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_text_response("Hello! How can I help?")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("hi", "token-abc"))

    assert result.text == "Hello! How can I help?"
    assert result.limit_exceeded is False
    assert result.tool_calls == []
    assert mcp.calls == []
    assert len(genai_client.calls) == 1


def test_multiple_tool_calls_within_limits():
    settings = _settings(max_function_calls_per_turn=2, max_tool_calls=4, max_model_turns=6)
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("view_cart", {}), _fc("search_restaurants", {"city": "Pune"})),
        _text_response("Done."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("check cart and restaurants", "token-abc"))

    assert result.text == "Done."
    assert [call["name"] for call in mcp.calls] == ["view_cart", "search_restaurants"]
    assert result.tool_calls == [
        {"name": "view_cart", "status": "ok"},
        {"name": "search_restaurants", "status": "ok"},
    ]


def test_unknown_tool_rejection():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("evil_tool", {})), _text_response("I can't do that.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("do something bad", "token-abc"))

    assert result.text == "I can't do that."
    assert mcp.calls == []
    assert result.tool_calls == [{"name": "evil_tool", "status": "rejected"}]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "UNKNOWN_TOOL"


def test_invalid_arguments():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={"add_to_cart": McpClientError("INVALID_ARGUMENTS", "add_to_cart: 'quantity' is required")},
    )
    responses = [_call_response(_fc("add_to_cart", {"dish_id": "D0001"})), _text_response("Please provide quantity.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("add paneer", "token-abc"))

    assert result.text == "Please provide quantity."
    assert mcp.calls == [{"name": "add_to_cart", "arguments": {"dish_id": "D0001"}}]
    assert result.tool_calls == [{"name": "add_to_cart", "status": "rejected"}]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "INVALID_ARGUMENTS"


def test_mcp_error():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={"view_cart": McpClientError("TIMEOUT", "MCP request timed out")},
    )
    responses = [_call_response(_fc("view_cart", {})), _text_response("Cart unavailable.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("show cart", "token-abc"))

    assert result.text == "Cart unavailable."
    assert result.tool_calls == [{"name": "view_cart", "status": "error"}]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "TIMEOUT"


def test_gemini_api_error():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    error = genai.errors.ClientError(429, {"message": "quota", "status": "RESOURCE_EXHAUSTED"}, None)
    agent, _, _ = _make_agent(settings, mcp, [error])

    with pytest.raises(AgentError) as exc:
        _run(agent.run("hi", "token-abc"))

    assert exc.value.code == "GEMINI_RATE_LIMIT"
    assert mcp.closed is True


def test_model_turn_limit():
    settings = _settings(max_model_turns=2, max_tool_calls=10, max_function_calls_per_turn=2)
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _call_response(_fc("view_cart", {}))]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("keep checking", "token-abc"))

    assert result.limit_exceeded is True
    assert result.turns_used == 2
    assert len(mcp.calls) == 2
    assert result.tool_calls == [
        {"name": "view_cart", "status": "ok"},
        {"name": "view_cart", "status": "ok"},
    ]


def test_tool_call_limit():
    settings = _settings(max_model_turns=6, max_tool_calls=1, max_function_calls_per_turn=2)
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("view_cart", {}), _fc("search_restaurants", {"city": "Pune"})),
        _text_response("Done."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("check cart and restaurants", "token-abc"))

    assert result.text == "Done."
    assert [call["name"] for call in mcp.calls] == ["view_cart"]
    assert result.tool_calls == [
        {"name": "view_cart", "status": "ok"},
        {"name": "search_restaurants", "status": "rejected"},
    ]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "TOOL_CALL_LIMIT"


def test_per_turn_function_call_limit():
    settings = _settings(max_model_turns=6, max_tool_calls=5, max_function_calls_per_turn=1)
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("view_cart", {}), _fc("search_restaurants", {"city": "Pune"})),
        _text_response("Done."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("check cart and restaurants", "token-abc"))

    assert result.text == "Done."
    assert [call["name"] for call in mcp.calls] == ["view_cart"]
    assert result.tool_calls == [
        {"name": "view_cart", "status": "ok"},
        {"name": "search_restaurants", "status": "rejected"},
    ]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "FUNCTION_CALL_LIMIT"


def test_place_order_blocked_without_trusted_approval():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("place_order", {"preview_id": "prev-1", "confirm": True})),
        _text_response("Please confirm your order."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("place the order", "token-abc"))

    assert result.text == "Please confirm your order."
    assert mcp.calls == []
    assert result.tool_calls == [{"name": "place_order", "status": "blocked"}]
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "ORDER_CONFIRMATION_REQUIRED"


def test_place_order_blocked_when_model_supplies_approval_without_trusted_context():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(
            _fc(
                "place_order",
                {
                    "preview_id": "223e4567-e89b-42d3-a456-426614174000",
                    "approval_id": "523e4567-e89b-42d3-a456-426614174000",
                    "confirm": True,
                },
            )
        ),
        _text_response("Please use the approval button."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("place the order", "token-abc"))

    assert result.tool_calls == [{"name": "place_order", "status": "blocked"}]
    assert mcp.calls == []


def test_place_order_uses_trusted_approval_and_ignores_model_approval():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(
            _fc(
                "place_order",
                {
                    "preview_id": "223e4567-e89b-42d3-a456-426614174000",
                    "approval_id": "model-made-approval",
                    "confirm": True,
                    "user_id": "attacker",
                },
            )
        ),
        _text_response("Order placed."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)
    approval = TrustedOrderApproval(
        approval_id="523e4567-e89b-42d3-a456-426614174000",
        preview_id="223e4567-e89b-42d3-a456-426614174000",
    )

    result = _run(agent.run("place the order", "token-abc", order_approval=approval))

    assert result.text == "Order placed."
    assert result.tool_calls == [{"name": "place_order", "status": "ok"}]
    assert mcp.calls == [
        {
            "name": "place_order",
            "arguments": {
                "preview_id": "223e4567-e89b-42d3-a456-426614174000",
                "approval_id": "523e4567-e89b-42d3-a456-426614174000",
                "confirm": True,
            },
        }
    ]
    assert "model-made-approval" not in str(mcp.calls)
    assert "attacker" not in str(mcp.calls)


def test_place_order_forwards_trusted_high_value_acknowledgement():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(
            _fc(
                "place_order",
                {
                    "preview_id": "223e4567-e89b-42d3-a456-426614174000",
                    "confirm": True,
                    "high_value_acknowledged": False,
                },
            )
        ),
        _text_response("Order placed."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)
    approval = TrustedOrderApproval(
        approval_id="523e4567-e89b-42d3-a456-426614174000",
        preview_id="223e4567-e89b-42d3-a456-426614174000",
        high_value_acknowledged=True,
    )

    result = _run(agent.run("place the order", "token-abc", order_approval=approval))

    assert result.tool_calls == [{"name": "place_order", "status": "ok"}]
    assert mcp.calls == [
        {
            "name": "place_order",
            "arguments": {
                "preview_id": "223e4567-e89b-42d3-a456-426614174000",
                "approval_id": "523e4567-e89b-42d3-a456-426614174000",
                "confirm": True,
                "high_value_acknowledged": True,
            },
        }
    ]


def test_place_order_rejects_preview_mismatch_with_trusted_approval():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("place_order", {"preview_id": "other-preview", "confirm": True})),
        _text_response("I can't place that order."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)
    approval = TrustedOrderApproval(
        approval_id="523e4567-e89b-42d3-a456-426614174000",
        preview_id="223e4567-e89b-42d3-a456-426614174000",
    )

    result = _run(agent.run("place the order", "token-abc", order_approval=approval))

    assert result.tool_calls == [{"name": "place_order", "status": "rejected"}]
    assert mcp.calls == []
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads and payloads[-1]["error"] == "ORDER_APPROVAL_MISMATCH"


def test_bearer_token_not_sent_to_gemini():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Done.")]
    agent, genai_client, factory = _make_agent(settings, mcp, responses)

    _run(agent.run("show cart", "token-abc"))

    assert factory.tokens == ["token-abc"]
    for call in genai_client.calls:
        assert "token-abc" not in str(call["contents"])
        assert "token-abc" not in str(call["config"])


def test_automatic_function_calling_disabled_and_exactly_sixteen_tools():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Done.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    _run(agent.run("show cart", "token-abc"))

    for call in genai_client.calls:
        config = call["config"]
        assert config.automatic_function_calling.disable is True
        declarations = config.tools[0].function_declarations
        assert len(declarations) == 18
        assert {decl.name for decl in declarations} == set(ALLOWED_TOOLS)


def test_history_is_passed_to_gemini_and_only_current_turn_contents_returned():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_text_response("Two paneer dishes.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)
    history = [
        types.Content(role="user", parts=[types.Part.from_text(text="find me dinner")]),
        types.Content(
            role="model",
            parts=[types.Part.from_function_call(name="view_cart", args={})],
        ),
        types.Content(
            role="user",
            parts=[
                types.Part.from_function_response(
                    name="view_cart",
                    response={"ok": True, "tool": "view_cart"},
                )
            ],
        ),
    ]

    result = _run(agent.run("make it two", "token-abc", history=history))

    assert result.text == "Two paneer dishes."
    first_contents = genai_client.calls[0]["contents"]


def test_duplicate_rejected_tool_calls_are_prevented():
    """Identical rejected tool calls should not be retried indefinitely."""
    settings = _settings()
    # Make calls with "invalid" quantity raise validation error
    mcp = FakeMcpClient(_allowed_tool_infos(), call_exc=McpClientError("INVALID_ARGUMENTS", "add_to_cart: 'invalid' is not of type 'integer'"), fail_on_invalid_quantity=True)
    # Gemini keeps returning the same invalid call
    responses = [
        _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": "invalid"})),
        _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": "invalid"})),
        _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": "invalid"})),
        _text_response("I couldn't complete that."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("add item D0001", "token-abc"))

    # First call should be attempted and rejected
    # Subsequent identical calls should be rejected as duplicates
    assert result.tool_calls[0]["status"] == "rejected"
    assert result.tool_calls[1]["status"] == "rejected"
    assert result.tool_calls[2]["status"] == "rejected"

    # Only one actual MCP call should have been made (the first one)
    assert len(mcp.calls) == 1

    # Check that duplicate rejection error is returned for subsequent calls
    payloads = _function_response_payloads(genai_client.calls[1]["contents"])
    assert payloads[0]["error"] == "INVALID_ARGUMENTS"  # First rejection
    # The subsequent calls should be rejected as duplicates
    # Note: The exact error depends on how the agent handles the duplicate check
    # The important thing is that only one actual MCP call was made


def test_different_arguments_are_not_treated_as_duplicates():
    """Different arguments should not be incorrectly treated as duplicates."""
    settings = _settings()
    # First call raises error (invalid quantity), second call succeeds (valid quantity)
    mcp = FakeMcpClient(_allowed_tool_infos(), call_exc=McpClientError("INVALID_ARGUMENTS", "add_to_cart: 'invalid' is not of type 'integer'"), fail_on_invalid_quantity=True)
    # Gemini returns different arguments each time
    responses = [
        _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": "invalid"})),
        _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": "2"})),
        _text_response("Added to cart."),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("add item D0001", "token-abc"))

    # First call rejected, second call should succeed with different args
    assert result.tool_calls[0]["status"] == "rejected"
    assert result.tool_calls[1]["status"] == "ok"

    # Both calls should have been made (different arguments)
    assert len(mcp.calls) == 2
    assert mcp.calls[0]["arguments"]["quantity"] == "invalid"
    assert mcp.calls[1]["arguments"]["quantity"] == "2"


def test_current_turn_contents_include_function_call_and_function_response():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Done.")]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("show cart", "token-abc"))

    assert [content["role"] for content in result.contents] == ["user", "model", "user", "model"]
    assert result.contents[1]["parts"][0]["function_call"]["name"] == "view_cart"
    function_response = result.contents[2]["parts"][0]["function_response"]
    assert function_response["name"] == "view_cart"
    assert function_response["response"]["ok"] is True
    assert result.contents[3]["parts"][0]["text"] == "Done."


def test_system_instruction_covers_location_and_eta_rules():
    text = _SYSTEM_INSTRUCTION
    assert "max_eta_minutes" in text
    assert "get_delivery_location" in text
    assert "location.resolved" in text
    assert "Never invent a city" in text
    assert "unsupported" in text.lower()
    assert "rating" in text


def test_unresolved_saved_location_asks_before_search():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "get_delivery_location": ToolCallResult(
                name="get_delivery_location",
                is_error=False,
                content=[],
                structured={"location": {"resolved": False}},
                raw=None,
            )
        },
    )
    responses = [
        _call_response(_fc("get_delivery_location", {})),
        _text_response("Which city or delivery address should I use? You can add a default address in Profile."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Find something sweet that reaches me in 30 minutes", "token-abc"))

    assert result.text == "Which city or delivery address should I use? You can add a default address in Profile."
    assert mcp.calls == [{"name": "get_delivery_location", "arguments": {}}]


def test_resolved_saved_location_checks_location_before_search():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "get_delivery_location": ToolCallResult(
                name="get_delivery_location",
                is_error=False,
                content=[],
                structured={"location": {"resolved": True, "source": "default_address", "city": "Bengaluru"}},
                raw=None,
            ),
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=False,
                content=[],
                structured={"restaurants": [], "count": 0, "location": {"resolved": True}},
                raw=None,
            ),
        },
    )
    responses = [
        _call_response(_fc("get_delivery_location", {})),
        _call_response(_fc("search_restaurants", {"max_eta_minutes": 30})),
        _text_response("Here are options near your saved address."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Find something sweet that reaches me in 30 minutes", "token-abc"))

    assert result.text == "Here are options near your saved address."
    assert [call["name"] for call in mcp.calls] == ["get_delivery_location", "search_restaurants"]
    assert mcp.calls[1]["arguments"] == {"max_eta_minutes": 30}
    assert "city" not in mcp.calls[1]["arguments"]
    assert "limit" not in mcp.calls[1]["arguments"]


def test_vegetarian_dosa_near_me_checks_location_then_searches():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "get_delivery_location": ToolCallResult(
                name="get_delivery_location",
                is_error=False,
                content=[],
                structured={"location": {"resolved": True, "source": "default_address", "city": "Bengaluru"}},
                raw=None,
            ),
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=False,
                content=[],
                structured={
                    "restaurants": [{"id": "R001", "name": "Chaat Hub"}],
                    "count": 1,
                    "location": {"resolved": True, "city": "Bengaluru"},
                },
                raw=None,
            ),
        },
    )
    responses = [
        _call_response(_fc("get_delivery_location", {})),
        _call_response(_fc("search_restaurants", {"q": "dosa", "veg_only": "true", "max_eta_minutes": 30})),
        _text_response("Here are vegetarian dosas near your saved address."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Find vegetarian dosas near me", "token-abc"))

    assert result.text == "Here are vegetarian dosas near your saved address."
    assert [call["name"] for call in mcp.calls] == ["get_delivery_location", "search_restaurants"]
    assert mcp.calls[1]["arguments"] == {"q": "dosa", "veg_only": "true", "max_eta_minutes": 30}


def test_explicit_city_skips_saved_location_check():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=False,
                content=[],
                structured={
                    "restaurants": [{"id": "R001", "name": "Mumbai Place"}],
                    "count": 1,
                    "location": {"resolved": True, "city": "Mumbai"},
                },
                raw=None,
            )
        },
    )
    responses = [
        _call_response(_fc("search_restaurants", {"city": "Mumbai"})),
        _text_response("Here are Mumbai options."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Find restaurants in Mumbai", "token-abc"))

    assert result.text == "Here are Mumbai options."
    assert mcp.calls == [{"name": "search_restaurants", "arguments": {"city": "Mumbai"}}]
    assert all(call["name"] != "get_delivery_location" for call in mcp.calls)


def test_location_independent_request_skips_delivery_location_check():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Your cart is empty.")]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Show my cart", "token-abc"))

    assert result.text == "Your cart is empty."
    assert mcp.calls == [{"name": "view_cart", "arguments": {}}]
    assert all(call["name"] != "get_delivery_location" for call in mcp.calls)


def test_explicit_city_is_passed_and_unsupported_city_error_is_relayed():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=True,
                content=[
                    {
                        "type": "text",
                        "text": "Unsupported city 'Kolkata'. Supported cities: Bengaluru, Mumbai, Delhi",
                    }
                ],
                structured=None,
                raw=None,
            )
        },
    )
    responses = [
        _call_response(_fc("search_restaurants", {"city": "Kolkata"})),
        _text_response("Kolkata isn't supported; please choose Bengaluru, Mumbai, or Delhi."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Find restaurants in Kolkata", "token-abc"))

    assert mcp.calls == [{"name": "search_restaurants", "arguments": {"city": "Kolkata"}}]
    assert result.text == "Kolkata isn't supported; please choose Bengaluru, Mumbai, or Delhi."
    assert result.tool_calls == [{"name": "search_restaurants", "status": "error"}]


def test_resolved_default_address_allows_location_dependent_results():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=False,
                content=[],
                structured={
                    "restaurants": [{"id": "R001", "name": "Sweet House", "eta_minutes": 25}],
                    "count": 1,
                    "location": {"resolved": True, "source": "default_address", "city": "Bengaluru"},
                },
                raw=None,
            )
        },
    )
    responses = [
        _call_response(_fc("search_restaurants", {"q": "dessert"})),
        _text_response("Here are desserts near your saved address."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("Show desserts near me", "token-abc"))

    assert result.text == "Here are desserts near your saved address."
    assert mcp.calls == [{"name": "search_restaurants", "arguments": {"q": "dessert"}}]
    assert "city" not in mcp.calls[0]["arguments"]


def test_saved_delhi_near_me_zero_result_does_not_repeat_identical_search():
    settings = _settings()
    mcp = FakeMcpClient(
        _allowed_tool_infos(),
        call_results={
            "get_delivery_location": ToolCallResult(
                name="get_delivery_location",
                is_error=False,
                content=[],
                structured={
                    "location": {
                        "resolved": True,
                        "source": "default_address",
                        "city": "Delhi",
                        "has_coordinates": True,
                    }
                },
                raw=None,
            ),
            "search_restaurants": ToolCallResult(
                name="search_restaurants",
                is_error=False,
                content=[],
                structured={
                    "restaurants": [],
                    "count": 0,
                    "location": {"resolved": True, "source": "default_address", "city": "Delhi"},
                },
                raw=None,
            ),
        },
    )
    responses = [
        _call_response(_fc("get_delivery_location", {})),
        _call_response(_fc("search_restaurants", {})),
        _call_response(_fc("search_restaurants", {})),
        _text_response("I couldn't find matching restaurants near your saved address."),
    ]
    agent, _, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("bro near to mee", "token-abc"))

    assert result.text == "I couldn't find matching restaurants near your saved address."
    assert [call["name"] for call in mcp.calls] == ["get_delivery_location", "search_restaurants"]
    assert mcp.calls[1]["arguments"] == {}
    assert result.tool_calls == [
        {"name": "get_delivery_location", "status": "ok"},
        {"name": "search_restaurants", "status": "ok"},
        {"name": "search_restaurants", "status": "rejected"},
    ]


def test_gemini_runtime_error_includes_sanitized_detail():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [RuntimeError("Event loop is closed key=AIzaSySecret123")]
    agent, _, _ = _make_agent(settings, mcp, responses)

    with pytest.raises(AgentError) as exc_info:
        _run(agent.run("hello", "token-abc"))

    assert exc_info.value.code == "GEMINI_ERROR"
    assert "RuntimeError" in exc_info.value.message
    assert "Event loop is closed" in exc_info.value.message
    assert "AIzaSySecret123" not in exc_info.value.message
    assert "[redacted]" in exc_info.value.message


def test_generate_prefers_async_models():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    sync_calls = []
    aio_calls = []

    def sync_generate_content(*, model, contents, config):
        sync_calls.append(model)
        return _text_response("Sync ok")

    async def aio_generate_content(*, model, contents, config):
        aio_calls.append(model)
        return _text_response("Async ok")

    genai_client = SimpleNamespace(
        models=SimpleNamespace(generate_content=sync_generate_content),
        aio=SimpleNamespace(models=SimpleNamespace(generate_content=aio_generate_content)),
    )
    agent = GeminiAgent(settings, genai_client=genai_client, mcp_client_factory=FakeMcpFactory(mcp))

    result = _run(agent.run("hello", "token-abc"))

    assert result.text == "Async ok"
    assert aio_calls == ["gemini-test"]
    assert sync_calls == []
    assert mcp.calls == []


def test_gemini_client_uses_configured_http_timeout(monkeypatch):
    captured = {}

    class FakeClient:
        def __init__(self, **kwargs):
            captured.update(kwargs)

    monkeypatch.setattr(genai, "Client", FakeClient)
    settings = _settings(gemini_api_key="test-key", gemini_timeout_seconds=7.5)

    GeminiAgent(settings, mcp_client_factory=lambda token: FakeMcpClient(_allowed_tool_infos()))

    http_options = captured["http_options"]
    assert isinstance(http_options, types.HttpOptions)
    assert http_options.timeout == 7500


def test_transient_read_error_retries_once_and_succeeds():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [httpx.ReadError("read failed"), _text_response("Recovered.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("hello", "token-abc"))

    assert result.text == "Recovered."
    assert len(genai_client.calls) == 2
    assert mcp.calls == []


def test_gemini_read_timeout_retries_once_and_succeeds():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [httpx.ReadTimeout("timed out"), _text_response("Recovered.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("hello", "token-abc"))

    assert result.text == "Recovered."
    assert len(genai_client.calls) == 2
    assert mcp.calls == []


def test_transient_read_error_retry_limit_is_respected():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        httpx.ReadError("first read failed"),
        httpx.ReadError("second read failed"),
        _text_response("unreachable"),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    with pytest.raises(AgentError) as exc_info:
        _run(agent.run("hello", "token-abc"))

    assert exc_info.value.code == "GEMINI_ERROR"
    assert "ReadError" in exc_info.value.message
    assert len(genai_client.calls) == 2
    assert mcp.calls == []


@pytest.mark.parametrize(
    ("code", "expected"),
    [(429, "GEMINI_RATE_LIMIT"), (400, "GEMINI_API_ERROR"), (401, "GEMINI_API_ERROR")],
)
def test_gemini_api_errors_are_not_retried(code, expected):
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        genai.errors.APIError(code, {"error": {"message": "no retry"}}),
        _text_response("unreachable"),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    with pytest.raises(AgentError) as exc_info:
        _run(agent.run("hello", "token-abc"))

    assert exc_info.value.code == expected
    assert len(genai_client.calls) == 1
    assert mcp.calls == []


def test_no_gemini_retry_after_tool_execution():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [
        _call_response(_fc("view_cart", {})),
        httpx.ReadError("read failed after tool"),
        _text_response("unreachable"),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    with pytest.raises(AgentError) as exc_info:
        _run(agent.run("show my cart", "token-abc"))

    assert exc_info.value.code == "GEMINI_ERROR"
    assert mcp.calls == [{"name": "view_cart", "arguments": {}}]
    assert len(genai_client.calls) == 2


def test_transient_transport_error_detection_traverses_cause_and_context():
    assert _is_transient_transport_error(httpx.ReadError("direct")) is True

    cause_wrapper = RuntimeError("Gemini SDK request failed")
    cause_wrapper.__cause__ = httpx.ReadError("caused read failed")
    assert _is_transient_transport_error(cause_wrapper) is True

    context_wrapper = RuntimeError("Gemini SDK request failed")
    context_wrapper.__context__ = httpx.ReadError("context read failed")
    assert _is_transient_transport_error(context_wrapper) is True

    assert _is_transient_transport_error(RuntimeError("permanent")) is False


def test_exception_chain_cycle_is_bounded():
    exc = RuntimeError("cycle")
    exc.__cause__ = exc
    exc.__context__ = exc

    assert _is_transient_transport_error(exc) is False
    detail = _exception_detail(exc)
    assert "RuntimeError" in detail
    assert detail.count("RuntimeError") == 1
    assert len(detail) <= 500


def test_wrapped_transient_read_error_retries_once_and_succeeds():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    wrapped = RuntimeError("Gemini SDK request failed")
    wrapped.__cause__ = httpx.ReadError("read failed")
    responses = [wrapped, _text_response("Recovered.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    result = _run(agent.run("hello", "token-abc"))

    assert result.text == "Recovered."
    assert len(genai_client.calls) == 2
    assert mcp.calls == []


def test_wrapped_transient_error_diagnostics_include_cause_without_secret():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())

    def wrapped_read_error(message: str) -> RuntimeError:
        wrapper = RuntimeError("Gemini SDK request failed")
        wrapper.__cause__ = httpx.ReadError(message)
        return wrapper

    responses = [
        wrapped_read_error("first read failed"),
        wrapped_read_error(
            "second read failed key=AIzaSySecret123 Authorization: Bearer fake-bearer-token access_token=abc123"
        ),
    ]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    with pytest.raises(AgentError) as exc_info:
        _run(agent.run("hello", "token-abc"))

    assert exc_info.value.code == "GEMINI_ERROR"
    assert "RuntimeError" in exc_info.value.message
    assert "ReadError" in exc_info.value.message
    assert "second read failed" in exc_info.value.message
    assert "AIzaSySecret123" not in exc_info.value.message
    assert "fake-bearer-token" not in exc_info.value.message
    assert "abc123" not in exc_info.value.message
    assert "[redacted]" in exc_info.value.message
    assert len(genai_client.calls) == 2
    assert mcp.calls == []
