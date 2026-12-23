import asyncio

import pytest

from twiggy_agent.conversation_client import ConversationClient, ConversationClientError


class FakeResponse:
    def __init__(self, status_code: int, data):
        self.status_code = status_code
        self._data = data

    def json(self):
        return self._data


class FakeAsyncClient:
    def __init__(self, response=None, exc=None):
        self.response = response
        self.exc = exc
        self.requests = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def request(self, method, url, json=None):
        self.requests.append({"method": method, "url": url, "json": json})
        if self.exc is not None:
            raise self.exc
        return self.response


def _make_client(response=None, exc=None):
    http_client = FakeAsyncClient(response=response, exc=exc)
    captured = {}

    def factory(*, headers, timeout):
        captured["headers"] = headers
        captured["timeout"] = timeout
        return http_client

    client = ConversationClient(
        "http://api.test/",
        "token-abc",
        connect_timeout_seconds=1.0,
        read_timeout_seconds=2.0,
        client_factory=factory,
    )
    return client, http_client, captured


def _run(coro):
    return asyncio.run(coro)


def test_create_conversation_posts_and_returns_conversation():
    response = FakeResponse(
        201,
        {"conversation": {"id": "00000000-0000-4000-8000-000000000001", "title": None}},
    )
    client, http_client, captured = _make_client(response=response)

    conversation = _run(client.create_conversation())

    assert conversation["id"] == "00000000-0000-4000-8000-000000000001"
    assert http_client.requests == [
        {"method": "POST", "url": "http://api.test/api/conversations", "json": {}}
    ]
    assert captured["headers"]["Authorization"] == "Bearer token-abc"


def test_create_conversation_with_title():
    response = FakeResponse(201, {"conversation": {"id": "conv", "title": "Dinner"}})
    client, http_client, _ = _make_client(response=response)

    _run(client.create_conversation("Dinner planning"))

    assert http_client.requests[0]["json"] == {"title": "Dinner planning"}


def test_get_conversation_loads_ordered_messages():
    conversation_id = "00000000-0000-4000-8000-000000000001"
    response = FakeResponse(
        200,
        {
            "conversation": {"id": conversation_id},
            "messages": [
                {"seq": 1, "payload": {"role": "user", "parts": [{"text": "hi"}]}},
                {"seq": 2, "payload": {"role": "model", "parts": [{"text": "hello"}]}},
            ],
        },
    )
    client, http_client, _ = _make_client(response=response)

    data = _run(client.get_conversation(conversation_id))

    assert data["messages"][0]["seq"] == 1
    assert http_client.requests == [
        {"method": "GET", "url": f"http://api.test/api/conversations/{conversation_id}", "json": None}
    ]


def test_append_messages_posts_batch():
    conversation_id = "00000000-0000-4000-8000-000000000001"
    messages = [{"role": "user", "parts": [{"text": "make it two"}]}]
    response = FakeResponse(
        201,
        {
            "conversation": {"id": conversation_id, "version": 2},
            "messages": [{"seq": 4, "payload": messages[0]}],
        },
    )
    client, http_client, _ = _make_client(response=response)

    data = _run(client.append_messages(conversation_id, messages))

    assert data["messages"][0]["seq"] == 4
    assert http_client.requests == [
        {
            "method": "POST",
            "url": f"http://api.test/api/conversations/{conversation_id}/messages",
            "json": {"messages": messages},
        }
    ]


def test_api_error_maps_code_and_never_exposes_token():
    response = FakeResponse(401, {"error": "Unauthorized", "code": "AUTH_REQUIRED"})
    client, _, _ = _make_client(response=response)

    with pytest.raises(ConversationClientError) as exc:
        _run(client.get_conversation("00000000-0000-4000-8000-000000000001"))

    assert exc.value.code == "AUTH_REQUIRED"
    assert exc.value.status_code == 401
    assert "token-abc" not in str(exc.value)
    assert "token-abc" not in exc.value.message


def test_timeout_maps_to_timeout_error():
    client, _, _ = _make_client(exc=TimeoutError("timed out"))

    with pytest.raises(ConversationClientError) as exc:
        _run(client.get_conversation("00000000-0000-4000-8000-000000000001"))

    assert exc.value.code == "TIMEOUT"


def test_invalid_conversation_id_rejected_before_http():
    response = FakeResponse(200, {"conversation": {}, "messages": []})
    client, http_client, _ = _make_client(response=response)

    with pytest.raises(ConversationClientError) as exc:
        _run(client.get_conversation("not-a-uuid"))
    assert exc.value.code == "INVALID_ARGUMENTS"

    with pytest.raises(ConversationClientError) as exc:
        _run(client.append_messages("   ", [{"role": "user", "parts": [{"text": "hi"}]}]))
    assert exc.value.code == "INVALID_ARGUMENTS"

    assert http_client.requests == []
