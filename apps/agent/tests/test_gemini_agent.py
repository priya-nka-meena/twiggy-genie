import asyncio
from types import SimpleNamespace

import pytest
from google import genai
from google.genai import types

from twiggy_agent.config import AgentSettings
from twiggy_agent.gemini_agent import AgentError, GeminiAgent, TrustedOrderApproval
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
        "search_restaurants",
        "get_menu",
        "view_cart",
        "track_order",
        "add_to_cart",
        "update_cart_item",
        "remove_cart_item",
        "clear_cart",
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
    def __init__(self, tools, *, call_results=None, call_exc=None):
        self.tools = tools
        self.call_results = call_results or {}
        self.call_exc = call_exc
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
        if self.call_exc is not None:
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


def test_automatic_function_calling_disabled_and_exactly_eleven_tools():
    settings = _settings()
    mcp = FakeMcpClient(_allowed_tool_infos())
    responses = [_call_response(_fc("view_cart", {})), _text_response("Done.")]
    agent, genai_client, _ = _make_agent(settings, mcp, responses)

    _run(agent.run("show cart", "token-abc"))

    for call in genai_client.calls:
        config = call["config"]
        assert config.automatic_function_calling.disable is True
        declarations = config.tools[0].function_declarations
        assert len(declarations) == 11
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
    assert len(first_contents) == 4
    assert [content.role for content in first_contents[:3]] == ["user", "model", "user"]
    assert first_contents[1].parts[0].function_call.name == "view_cart"
    assert first_contents[2].parts[0].function_response.name == "view_cart"
    assert first_contents[3].role == "user"
    assert first_contents[3].parts[0].text == "make it two"

    assert len(result.contents) == 2
    assert [content["role"] for content in result.contents] == ["user", "model"]
    assert result.contents[0]["parts"][0]["text"] == "make it two"
    assert result.contents[1]["parts"][0]["text"] == "Two paneer dishes."
    assert all(content["parts"][0].get("text") != "find me dinner" for content in result.contents)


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
