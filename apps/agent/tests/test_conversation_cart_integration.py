import asyncio
from types import SimpleNamespace

from twiggy_agent.config import AgentSettings
from twiggy_agent.conversation_client import ConversationClient
from twiggy_agent.gemini_agent import GeminiAgent
from twiggy_agent.history_codec import payloads_to_contents
from twiggy_agent.mcp_client import ToolCallResult, ToolInfo


TOKEN = "token-abc"
CONVERSATION_ID = "00000000-0000-4000-8000-0000000000aa"
CART_ITEM_ID = "423e4567-e89b-42d3-a456-426614174000"
PREVIEW_ID = "223e4567-e89b-42d3-a456-426614174000"


class FakeResponse:
    def __init__(self, status_code: int, data):
        self.status_code = status_code
        self._data = data

    def json(self):
        return self._data


class FakeConversationHttpClient:
    def __init__(self):
        self.requests = []
        self.conversations = {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def request(self, method, url, json=None):
        self.requests.append({"method": method, "url": url, "json": json})
        path = url.split("/api/conversations", 1)[1] if "/api/conversations" in url else url

        if method == "POST" and path in ("", "/"):
            body = json or {}
            conversation = {
                "id": CONVERSATION_ID,
                "title": body.get("title"),
                "version": 1,
                "last_message_at": None,
                "created_at": "2026-01-01T00:00:00.000Z",
                "updated_at": "2026-01-01T00:00:00.000Z",
            }
            self.conversations[CONVERSATION_ID] = {"conversation": conversation, "messages": []}
            return FakeResponse(201, {"conversation": conversation})

        if method == "GET" and path.startswith("/") and not path.endswith("/messages"):
            conversation_id = path.strip("/").split("/")[0]
            stored = self.conversations.get(conversation_id)
            if stored is None:
                return FakeResponse(404, {"error": "Conversation not found", "code": "CONVERSATION_NOT_FOUND"})
            return FakeResponse(
                200,
                {"conversation": stored["conversation"], "messages": stored["messages"]},
            )

        if method == "POST" and path.endswith("/messages"):
            conversation_id = path.strip("/").split("/")[0]
            stored = self.conversations.get(conversation_id)
            if stored is None:
                return FakeResponse(404, {"error": "Conversation not found", "code": "CONVERSATION_NOT_FOUND"})
            payloads = (json or {}).get("messages") or []
            inserted = []
            for payload in payloads:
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
            stored["conversation"]["version"] += 1
            stored["conversation"]["last_message_at"] = "2026-01-01T00:00:00.000Z"
            return FakeResponse(
                201,
                {"conversation": stored["conversation"], "messages": inserted},
            )

        return FakeResponse(404, {"error": "not found", "code": "NOT_FOUND"})


def make_conversation_client(http_client):
    captured = {}

    def factory(*, headers, timeout):
        captured["headers"] = headers
        captured["timeout"] = timeout
        return http_client

    client = ConversationClient(
        "http://api.test",
        TOKEN,
        connect_timeout_seconds=1.0,
        read_timeout_seconds=2.0,
        client_factory=factory,
    )
    return client, captured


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
    )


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


def _ok_structured(name: str, structured: dict) -> ToolCallResult:
    return ToolCallResult(
        name=name,
        is_error=False,
        content=[{"type": "text", "text": "{}"}],
        structured=structured,
        raw=None,
    )


def _cart(quantity: int) -> dict:
    return {
        "id": "cart-1",
        "items": [{"id": CART_ITEM_ID, "dish_id": "D0001", "quantity": quantity}],
        "item_count": 1,
    }


def _call_results() -> dict:
    return {
        "search_restaurants": _ok_structured(
            "search_restaurants",
            {"restaurants": [{"id": "R001", "name": "Paneer Pizza House"}]},
        ),
        "get_menu": _ok_structured(
            "get_menu",
            {"restaurant_id": "R001", "items": [{"id": "D0001", "name": "Paneer Pizza"}]},
        ),
        "view_cart": _ok_structured("view_cart", {"cart": _cart(1)}),
        "add_to_cart": _ok_structured("add_to_cart", {"cart": _cart(1)}),
        "update_cart_item": _ok_structured("update_cart_item", {"cart": _cart(2)}),
    }


class FakeMcpClient:
    def __init__(self, tools, call_results, calls):
        self.tools = tools
        self.call_results = call_results
        self.calls = calls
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
        result = self.call_results.get(name)
        if result is None:
            result = _ok_structured(name, {"ok": True})
        if isinstance(result, Exception):
            raise result
        return result


class FakeMcpFactory:
    def __init__(self, tools, call_results):
        self.tools = tools
        self.call_results = call_results
        self.calls = []
        self.tokens = []

    def __call__(self, token):
        self.tokens.append(token)
        return FakeMcpClient(self.tools, self.call_results, self.calls)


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


def _function_response_for(contents, name: str):
    for content in contents:
        for part in content.get("parts", []):
            function_response = part.get("function_response")
            if function_response and function_response.get("name") == name:
                return function_response.get("response")
    return None


def _run(coro):
    return asyncio.run(coro)


def test_multi_turn_cart_conversation_persists_and_updates_quantity():
    http_client = FakeConversationHttpClient()
    conversation_client, conversation_captured = make_conversation_client(http_client)

    tools = _allowed_tool_infos()
    call_results = _call_results()
    mcp_factory = FakeMcpFactory(tools, call_results)
    gemini_client = FakeGeminiClient(
        [
            _call_response(
                _fc("search_restaurants", {"city": "Pune"}),
                _fc("get_menu", {"restaurant_id": "R001"}),
            ),
            _call_response(_fc("add_to_cart", {"dish_id": "D0001", "quantity": 1})),
            _text_response("Added one paneer pizza."),
            _call_response(_fc("view_cart", {})),
            _call_response(_fc("update_cart_item", {"cart_item_id": CART_ITEM_ID, "quantity": 2})),
            _text_response("Updated to two."),
            _call_response(_fc("place_order", {"preview_id": PREVIEW_ID, "confirm": True})),
            _text_response("Please confirm your order."),
        ]
    )
    agent = GeminiAgent(_settings(), genai_client=gemini_client, mcp_client_factory=mcp_factory)

    async def scenario():
        conversation = await conversation_client.create_conversation("Paneer pizza")
        assert conversation["id"] == CONVERSATION_ID

        turn1 = await agent.run("Add one paneer pizza to my cart.", TOKEN)
        assert [call["name"] for call in turn1.tool_calls] == [
            "search_restaurants",
            "get_menu",
            "add_to_cart",
        ]
        assert all(call["status"] == "ok" for call in turn1.tool_calls)
        assert [call["name"] for call in mcp_factory.calls] == [
            "search_restaurants",
            "get_menu",
            "add_to_cart",
        ]
        assert mcp_factory.calls[2]["arguments"] == {"dish_id": "D0001", "quantity": 1}
        assert _function_response_for(turn1.contents, "add_to_cart")["cart"]["items"][0]["quantity"] == 1
        assert [content["role"] for content in turn1.contents] == [
            "user",
            "model",
            "user",
            "model",
            "user",
            "model",
        ]

        append1 = await conversation_client.append_messages(CONVERSATION_ID, turn1.contents)
        assert [message["seq"] for message in append1["messages"]] == [1, 2, 3, 4, 5, 6]

        loaded = await conversation_client.get_conversation(CONVERSATION_ID)
        assert [message["seq"] for message in loaded["messages"]] == [1, 2, 3, 4, 5, 6]
        history = payloads_to_contents([message["payload"] for message in loaded["messages"]])
        assert len(history) == 6
        assert history[3].parts[0].function_call.name == "add_to_cart"
        assert history[4].parts[0].function_response.name == "add_to_cart"

        turn2 = await agent.run("Make it two.", TOKEN, history=history)
        assert [call["name"] for call in turn2.tool_calls] == ["view_cart", "update_cart_item"]
        assert all(call["status"] == "ok" for call in turn2.tool_calls)
        assert mcp_factory.calls[3]["arguments"] == {}
        assert mcp_factory.calls[4]["arguments"] == {"cart_item_id": CART_ITEM_ID, "quantity": 2}
        assert _function_response_for(turn2.contents, "update_cart_item")["cart"]["items"][0]["quantity"] == 2
        assert [content["role"] for content in turn2.contents] == [
            "user",
            "model",
            "user",
            "model",
            "user",
            "model",
        ]

        append2 = await conversation_client.append_messages(CONVERSATION_ID, turn2.contents)
        assert [message["seq"] for message in append2["messages"]] == [7, 8, 9, 10, 11, 12]

        final = await conversation_client.get_conversation(CONVERSATION_ID)
        assert [message["seq"] for message in final["messages"]] == list(range(1, 13))
        assert [message["payload"]["role"] for message in final["messages"]] == [
            "user",
            "model",
            "user",
            "model",
            "user",
            "model",
        ] * 2
        assert final["messages"][11]["payload"]["parts"][0]["text"] == "Updated to two."

        turn2_first_contents = gemini_client.calls[3]["contents"]
        assert len(turn2_first_contents) == 7
        assert turn2_first_contents[3].parts[0].function_call.name == "add_to_cart"
        assert turn2_first_contents[4].parts[0].function_response.name == "add_to_cart"
        assert turn2_first_contents[6].parts[0].text == "Make it two."
        assert TOKEN not in str(turn2_first_contents)
        assert TOKEN not in str(gemini_client.calls[3]["config"])

        history2 = payloads_to_contents([message["payload"] for message in final["messages"]])
        turn3 = await agent.run("Place the order.", TOKEN, history=history2)
        assert turn3.tool_calls == [{"name": "place_order", "status": "blocked"}]
        assert [call["name"] for call in mcp_factory.calls] == [
            "search_restaurants",
            "get_menu",
            "add_to_cart",
            "view_cart",
            "update_cart_item",
        ]
        assert mcp_factory.calls.count({"name": "update_cart_item", "arguments": {"cart_item_id": CART_ITEM_ID, "quantity": 2}}) == 1

        assert conversation_captured["headers"]["Authorization"] == f"Bearer {TOKEN}"
        assert mcp_factory.tokens == [TOKEN, TOKEN, TOKEN]

    _run(scenario())
