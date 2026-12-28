import asyncio
from types import SimpleNamespace

import pytest

from twiggy_agent.config import AgentSettings
from twiggy_agent.conversation_client import ConversationClientError
from twiggy_agent.gemini_agent import AgentError, AgentTurnResult, GeminiAgent, TrustedOrderApproval
from twiggy_agent.history_codec import payloads_to_contents
from twiggy_agent.mcp_client import ToolCallResult, ToolInfo
from twiggy_agent.orchestrator import ConversationOrchestrator, OrchestratorError


TOKEN = "token-abc"
CONVERSATION_ID = "00000000-0000-4000-8000-0000000000aa"
OTHER_CONVERSATION_ID = "00000000-0000-4000-8000-0000000000bb"
PREVIEW_ID = "223e4567-e89b-42d3-a456-426614174000"
APPROVAL_ID = "523e4567-e89b-42d3-a456-426614174000"


def _settings() -> AgentSettings:
    return AgentSettings(
        mcp_server_url="http://mcp.test/mcp",
        mcp_connect_timeout_seconds=1.0,
        mcp_read_timeout_seconds=2.0,
        gemini_api_key=None,
        gemini_model="gemini-test",
        max_model_turns=6,
        max_tool_calls=8,
        max_function_calls_per_turn=2,
        api_base_url="http://api.test",
        api_connect_timeout_seconds=1.0,
        api_read_timeout_seconds=2.0,
    )


def _run(coro):
    return asyncio.run(coro)


def _user_payload(text: str) -> dict:
    return {"role": "user", "parts": [{"text": text}]}


def _model_payload(text: str) -> dict:
    return {"role": "model", "parts": [{"text": text}]}


def _function_call_payload(name: str, args: dict) -> dict:
    return {"role": "model", "parts": [{"function_call": {"name": name, "args": args}}]}


def _function_response_payload(name: str, response: dict) -> dict:
    return {"role": "user", "parts": [{"function_response": {"name": name, "response": response}}]}


def _turn_result(contents: list[dict], *, text: str = "Done", tool_calls=None) -> AgentTurnResult:
    return AgentTurnResult(
        text=text,
        tool_calls=tool_calls or [],
        turns_used=1,
        limit_exceeded=False,
        contents=contents,
    )


class FakeConversationClient:
    def __init__(self, conversations=None):
        self.conversations = conversations or {}
        self.calls = []
        self.append_error = None

    async def create_conversation(self, title=None):
        self.calls.append({"method": "create_conversation", "title": title})
        conversation = {
            "id": CONVERSATION_ID,
            "title": title,
            "version": 1,
            "last_message_at": None,
            "created_at": "2026-01-01T00:00:00.000Z",
            "updated_at": "2026-01-01T00:00:00.000Z",
        }
        self.conversations[CONVERSATION_ID] = {"conversation": conversation, "messages": []}
        return conversation

    async def get_conversation(self, conversation_id: str):
        self.calls.append({"method": "get_conversation", "conversation_id": conversation_id})
        stored = self.conversations.get(conversation_id)
        if stored is None:
            raise ConversationClientError("CONVERSATION_NOT_FOUND", "Conversation not found", status_code=404)
        return {"conversation": stored["conversation"], "messages": stored["messages"]}

    async def append_messages(self, conversation_id: str, messages: list[dict]):
        self.calls.append({"method": "append_messages", "conversation_id": conversation_id, "messages": messages})
        if self.append_error is not None:
            raise self.append_error
        stored = self.conversations.get(conversation_id)
        if stored is None:
            raise ConversationClientError("CONVERSATION_NOT_FOUND", "Conversation not found", status_code=404)
        inserted = []
        for payload in messages:
            seq = len(stored["messages"]) + 1
            message = {
                "id": f"msg-{seq}",
                "conversation_id": conversation_id,
                "seq": seq,
                "payload": payload,
                "created_at": "2026-01-01T00:00:00.000Z",
            }
            stored["messages"].append(message)
            inserted.append(message)
        return {"conversation": stored["conversation"], "messages": inserted}


class FakeAgent:
    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls = []

    async def run(self, user_message, access_token, *, history=None, order_approval=None):
        self.calls.append(
            {
                "user_message": user_message,
                "access_token": access_token,
                "history": history,
                "order_approval": order_approval,
            }
        )
        if self.error is not None:
            raise self.error
        return self.result


def _make_orchestrator(agent, conversation_client, tokens=None):
    def factory(access_token: str):
        if tokens is not None:
            tokens.append(access_token)
        return conversation_client

    return ConversationOrchestrator(_settings(), agent=agent, conversation_client_factory=factory)


def test_creates_conversation_runs_agent_and_persists_only_new_turn():
    conversation_client = FakeConversationClient()
    contents = [
        _user_payload("Add one paneer pizza"),
        _function_call_payload("add_to_cart", {"dish_id": "D0001", "quantity": 1}),
        _function_response_payload("add_to_cart", {"cart": {"items": [{"id": "ci1"}]}}),
        _model_payload("Added one paneer pizza."),
    ]
    agent = FakeAgent(
        _turn_result(
            contents,
            text="Added one paneer pizza.",
            tool_calls=[{"name": "add_to_cart", "status": "ok"}],
        )
    )
    tokens = []
    orchestrator = _make_orchestrator(agent, conversation_client, tokens)

    result = _run(orchestrator.run_turn(TOKEN, "Add one paneer pizza", title="Pizza"))

    assert result.conversation_id == CONVERSATION_ID
    assert result.text == "Added one paneer pizza."
    assert result.tool_calls == [{"name": "add_to_cart", "status": "ok"}]
    assert result.tool_results == [
        {"name": "add_to_cart", "response": {"cart": {"items": [{"id": "ci1"}]}}}
    ]
    assert result.persisted_messages == 4
    assert tokens == [TOKEN]
    assert agent.calls[0]["access_token"] == TOKEN
    assert agent.calls[0]["history"] == []
    assert agent.calls[0]["order_approval"] is None

    assert conversation_client.calls[0] == {"method": "create_conversation", "title": "Pizza"}
    append_call = conversation_client.calls[1]
    assert append_call["method"] == "append_messages"
    assert append_call["conversation_id"] == CONVERSATION_ID
    assert append_call["messages"] == contents
    assert "user_id" not in str(conversation_client.calls)
    assert "user_id" not in str(agent.calls)


def test_continues_existing_conversation_restores_history_and_persists_only_new_turn():
    stored_messages = [
        {"seq": 3, "payload": _function_response_payload("add_to_cart", {"cart": {"items": [{"id": "ci1"}]}})},
        {"seq": 1, "payload": _user_payload("Add one pizza")},
        {"seq": 4, "payload": _model_payload("Added one pizza.")},
        {"seq": 2, "payload": _function_call_payload("add_to_cart", {"dish_id": "D0001", "quantity": 1})},
    ]
    conversation_client = FakeConversationClient(
        {
            CONVERSATION_ID: {
                "conversation": {"id": CONVERSATION_ID, "title": None, "version": 1},
                "messages": stored_messages,
            }
        }
    )
    new_contents = [_user_payload("Make it two"), _model_payload("Updated to two.")]
    agent = FakeAgent(_turn_result(new_contents, text="Updated to two."))
    orchestrator = _make_orchestrator(agent, conversation_client)

    result = _run(orchestrator.run_turn(TOKEN, "Make it two", conversation_id=CONVERSATION_ID))

    assert result.conversation_id == CONVERSATION_ID
    assert result.persisted_messages == 2
    assert conversation_client.calls[0] == {
        "method": "get_conversation",
        "conversation_id": CONVERSATION_ID,
    }
    assert all(call["method"] != "create_conversation" for call in conversation_client.calls)

    history = agent.calls[0]["history"]
    assert len(history) == 4
    assert [content.role for content in history] == ["user", "model", "user", "model"]
    assert history[0].parts[0].text == "Add one pizza"
    assert history[1].parts[0].function_call.name == "add_to_cart"
    assert history[2].parts[0].function_response.name == "add_to_cart"
    assert history[3].parts[0].text == "Added one pizza."

    append_call = conversation_client.calls[1]
    assert append_call["method"] == "append_messages"
    assert append_call["messages"] == new_contents
    stored = conversation_client.conversations[CONVERSATION_ID]["messages"]
    assert sorted(message["seq"] for message in stored) == [1, 2, 3, 4, 5, 6]
    assert stored[4]["payload"] == new_contents[0]
    assert stored[5]["payload"] == new_contents[1]


def test_cross_user_or_missing_conversation_is_rejected_without_agent_or_append():
    conversation_client = FakeConversationClient()
    agent = FakeAgent(_turn_result([_user_payload("hi"), _model_payload("hello")]))
    orchestrator = _make_orchestrator(agent, conversation_client)

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "hi", conversation_id=OTHER_CONVERSATION_ID))

    assert exc.value.code == "CONVERSATION_NOT_FOUND"
    assert exc.value.status_code == 404
    assert agent.calls == []
    assert all(call["method"] != "append_messages" for call in conversation_client.calls)


def test_agent_failure_does_not_persist_partial_turn():
    conversation_client = FakeConversationClient()
    agent = FakeAgent(error=AgentError("GEMINI_API_ERROR", "Gemini API error 500"))
    orchestrator = _make_orchestrator(agent, conversation_client)

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "hello"))

    assert exc.value.code == "GEMINI_API_ERROR"
    assert conversation_client.calls[0]["method"] == "create_conversation"
    assert all(call["method"] != "append_messages" for call in conversation_client.calls)
    assert conversation_client.conversations[CONVERSATION_ID]["messages"] == []


def test_conversation_append_failure_surfaces_without_retry():
    conversation_client = FakeConversationClient()
    conversation_client.append_error = ConversationClientError("TIMEOUT", "Conversation API request timed out")
    agent = FakeAgent(_turn_result([_user_payload("hi"), _model_payload("hello")], text="hello"))
    orchestrator = _make_orchestrator(agent, conversation_client)

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "hi"))

    assert exc.value.code == "TIMEOUT"
    append_calls = [call for call in conversation_client.calls if call["method"] == "append_messages"]
    assert len(append_calls) == 1


def test_forwards_trusted_order_approval_to_agent():
    conversation_client = FakeConversationClient(
        {
            CONVERSATION_ID: {
                "conversation": {"id": CONVERSATION_ID, "title": None, "version": 1},
                "messages": [],
            }
        }
    )
    agent = FakeAgent(_turn_result([_user_payload("Confirm and place the order."), _model_payload("Placing order.")]))
    orchestrator = _make_orchestrator(agent, conversation_client)
    approval = TrustedOrderApproval(approval_id=APPROVAL_ID, preview_id=PREVIEW_ID)

    result = _run(
        orchestrator.run_turn(
            TOKEN,
            "Confirm and place the order.",
            conversation_id=CONVERSATION_ID,
            order_approval=approval,
        )
    )

    assert result.conversation_id == CONVERSATION_ID
    forwarded = agent.calls[0]["order_approval"]
    assert forwarded is approval
    assert isinstance(forwarded, TrustedOrderApproval)
    assert forwarded.preview_id == PREVIEW_ID
    assert forwarded.approval_id == APPROVAL_ID
    assert forwarded.high_value_acknowledged is False


def test_invalid_inputs_are_rejected_before_any_client_call():
    conversation_client = FakeConversationClient()
    agent = FakeAgent(_turn_result([_user_payload("hi"), _model_payload("hello")]))
    orchestrator = _make_orchestrator(agent, conversation_client)

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn("", "hi"))
    assert exc.value.code == "AUTH_REQUIRED"

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "   "))
    assert exc.value.code == "INVALID_ARGUMENTS"

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "hi", conversation_id="not-a-uuid"))
    assert exc.value.code == "INVALID_ARGUMENTS"

    with pytest.raises(OrchestratorError) as exc:
        _run(orchestrator.run_turn(TOKEN, "hi", order_approval={"approval_id": "a", "preview_id": "p"}))
    assert exc.value.code == "INVALID_ARGUMENTS"

    with pytest.raises(OrchestratorError) as exc:
        _run(
            orchestrator.run_turn(
                TOKEN,
                "hi",
                order_approval=TrustedOrderApproval(
                    approval_id="a",
                    preview_id="p",
                    high_value_acknowledged="yes",
                ),
            )
        )
    assert exc.value.code == "INVALID_ARGUMENTS"

    assert conversation_client.calls == []
    assert agent.calls == []


def _fc(name: str, args=None) -> SimpleNamespace:
    return SimpleNamespace(name=name, args=args if args is not None else {})


def _text_response(text: str) -> SimpleNamespace:
    return SimpleNamespace(
        candidates=[SimpleNamespace(content=SimpleNamespace(role="model", parts=[SimpleNamespace(text=text)]))],
        function_calls=[],
    )


def _call_response(*calls) -> SimpleNamespace:
    parts = [SimpleNamespace(function_call=SimpleNamespace(name=call.name, args=call.args)) for call in calls]
    return SimpleNamespace(
        candidates=[SimpleNamespace(content=SimpleNamespace(role="model", parts=parts))],
        function_calls=list(calls),
    )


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


class FakeMcpClient:
    def __init__(self, tools, calls):
        self.tools = tools
        self.calls = calls

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def list_tools(self):
        return self.tools

    async def call_tool(self, name, arguments=None):
        self.calls.append({"name": name, "arguments": arguments})
        return ToolCallResult(name=name, is_error=False, content=[], structured={"ok": True}, raw=None)


class FakeMcpFactory:
    def __init__(self, tools):
        self.tools = tools
        self.calls = []
        self.tokens = []

    def __call__(self, token):
        self.tokens.append(token)
        return FakeMcpClient(self.tools, self.calls)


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


def test_order_placement_remains_blocked_without_trusted_approval():
    conversation_client = FakeConversationClient()
    mcp_factory = FakeMcpFactory(_allowed_tool_infos())
    gemini_client = FakeGeminiClient(
        [
            _call_response(
                _fc(
                    "place_order",
                    {
                        "preview_id": PREVIEW_ID,
                        "approval_id": "model-made-approval",
                        "confirm": True,
                        "user_id": "attacker",
                    },
                )
            ),
            _text_response("Please use the approval button."),
        ]
    )
    agent = GeminiAgent(_settings(), genai_client=gemini_client, mcp_client_factory=mcp_factory)
    orchestrator = _make_orchestrator(agent, conversation_client)

    result = _run(orchestrator.run_turn(TOKEN, "Place the order"))

    assert result.tool_calls == [{"name": "place_order", "status": "blocked"}]
    assert mcp_factory.calls == []
    assert mcp_factory.tokens == [TOKEN]
    blocked = [item for item in result.tool_results if item["name"] == "place_order"]
    assert blocked and blocked[0]["response"]["error"] == "ORDER_CONFIRMATION_REQUIRED"

    stored = conversation_client.conversations[CONVERSATION_ID]["messages"]
    assert stored
    assert TOKEN not in str(stored)
    assert "model-made-approval" not in str(result.tool_results)
    assert "attacker" not in str(result.tool_results)
