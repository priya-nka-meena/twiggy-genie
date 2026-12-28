import asyncio
import json
from dataclasses import asdict

import pytest

from twiggy_agent.config import AgentSettings
from twiggy_agent.gemini_agent import TrustedOrderApproval
from twiggy_agent.orchestrator import OrchestratorError, OrchestratorTurnResult
from twiggy_agent.server import AgentTurnHandler, create_server


CONVERSATION_ID = "00000000-0000-4000-8000-0000000000aa"
PREVIEW_ID = "223e4567-e89b-42d3-a456-426614174000"
APPROVAL_ID = "523e4567-e89b-42d3-a456-426614174000"
SECRET = "internal-secret"
TOKEN = "user-token"


def _run(coro):
    return asyncio.run(coro)


def _settings(**overrides) -> AgentSettings:
    base = {
        "mcp_server_url": "http://mcp.test/mcp",
        "mcp_connect_timeout_seconds": 1.0,
        "mcp_read_timeout_seconds": 2.0,
        "gemini_api_key": None,
        "gemini_model": "gemini-test",
        "api_base_url": "http://api.test",
        "agent_internal_secret": SECRET,
        "agent_host": "127.0.0.1",
        "agent_port": 8001,
        "agent_max_body_bytes": 65536,
    }
    base.update(overrides)
    return AgentSettings(**base)


def _result() -> OrchestratorTurnResult:
    return OrchestratorTurnResult(
        conversation_id=CONVERSATION_ID,
        text="Hello",
        tool_calls=[{"name": "view_cart", "status": "ok"}],
        tool_results=[{"name": "view_cart", "response": {"cart": {"items": []}}}],
        turns_used=1,
        limit_exceeded=False,
        persisted_messages=2,
    )


class FakeOrchestrator:
    def __init__(self, result=None, error=None):
        self.result = result if result is not None else _result()
        self.error = error
        self.calls = []

    async def run_turn(self, access_token, user_message, *, conversation_id=None, title=None, order_approval=None):
        self.calls.append(
            {
                "access_token": access_token,
                "user_message": user_message,
                "conversation_id": conversation_id,
                "title": title,
                "order_approval": order_approval,
            }
        )
        if self.error is not None:
            raise self.error
        return self.result


def _handler(orchestrator=None):
    return AgentTurnHandler(orchestrator or FakeOrchestrator(), SECRET)


def _body(payload) -> bytes:
    return json.dumps(payload).encode("utf-8")


def test_valid_turn_returns_orchestrator_result_without_leaking_token():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    status, payload = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body({"message": "hi"}),
        )
    )

    assert status == 200
    assert payload == asdict(_result())
    assert orchestrator.calls == [
        {
            "access_token": TOKEN,
            "user_message": "hi",
            "conversation_id": None,
            "title": None,
            "order_approval": None,
        }
    ]
    assert TOKEN not in json.dumps(payload)
    assert SECRET not in json.dumps(payload)


def test_existing_conversation_id_is_forwarded():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    status, _ = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body({"message": "more", "conversation_id": CONVERSATION_ID}),
        )
    )

    assert status == 200
    assert orchestrator.calls[0]["conversation_id"] == CONVERSATION_ID


def test_rejects_missing_or_wrong_internal_secret():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    for secret in (None, "wrong-secret"):
        status, payload = _run(
            handler.handle_turn(
                authorization=f"Bearer {TOKEN}",
                internal_secret=secret,
                body=_body({"message": "hi"}),
            )
        )
        assert status == 403
        assert payload["code"] == "INTERNAL_AUTH_REQUIRED"
    assert orchestrator.calls == []


def test_rejects_missing_bearer_token():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    status, payload = _run(
        handler.handle_turn(
            authorization=None,
            internal_secret=SECRET,
            body=_body({"message": "hi"}),
        )
    )

    assert status == 401
    assert payload["code"] == "AUTH_REQUIRED"
    assert orchestrator.calls == []


def test_rejects_extra_body_keys_including_identity_and_approval():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    for body in (
        {"message": "hi", "user_id": "user-1"},
        {"message": "hi", "approval_id": "approval-1"},
        {"message": "hi", "order_approval_extra": {"approval_id": "a", "preview_id": "p"}},
    ):
        status, payload = _run(
            handler.handle_turn(
                authorization=f"Bearer {TOKEN}",
                internal_secret=SECRET,
                body=_body(body),
            )
        )
        assert status == 400
        assert payload["code"] == "INVALID_REQUEST"
    assert orchestrator.calls == []


def test_forwards_valid_order_approval_to_orchestrator():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    status, _ = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body(
                {
                    "message": "Confirm and place the order.",
                    "conversation_id": CONVERSATION_ID,
                    "order_approval": {
                        "preview_id": PREVIEW_ID,
                        "approval_id": APPROVAL_ID,
                        "high_value_acknowledged": True,
                    },
                }
            ),
        )
    )

    assert status == 200
    approval = orchestrator.calls[0]["order_approval"]
    assert isinstance(approval, TrustedOrderApproval)
    assert approval.preview_id == PREVIEW_ID
    assert approval.approval_id == APPROVAL_ID
    assert approval.high_value_acknowledged is True


def test_rejects_malformed_order_approval_without_calling_orchestrator():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    cases = [
        {"preview_id": PREVIEW_ID},
        {"approval_id": APPROVAL_ID},
        {"preview_id": PREVIEW_ID, "approval_id": APPROVAL_ID, "extra": "no"},
        {"preview_id": PREVIEW_ID, "approval_id": APPROVAL_ID, "high_value_acknowledged": False},
        {"preview_id": PREVIEW_ID, "approval_id": APPROVAL_ID, "high_value_acknowledged": "yes"},
        {"preview_id": "not-a-uuid", "approval_id": APPROVAL_ID},
        {"preview_id": PREVIEW_ID, "approval_id": 123},
        "not-an-object",
    ]
    for approval in cases:
        status, payload = _run(
            handler.handle_turn(
                authorization=f"Bearer {TOKEN}",
                internal_secret=SECRET,
                body=_body({"message": "hi", "order_approval": approval}),
            )
        )
        assert status == 400
        assert payload["code"] == "INVALID_ARGUMENTS"
    assert orchestrator.calls == []


def test_rejects_invalid_json_and_missing_message():
    orchestrator = FakeOrchestrator()
    handler = _handler(orchestrator)

    status, payload = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=b"not-json",
        )
    )
    assert status == 400
    assert payload["code"] == "INVALID_REQUEST"

    status, payload = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body({"conversation_id": CONVERSATION_ID}),
        )
    )
    assert status == 400
    assert payload["code"] == "INVALID_ARGUMENTS"
    assert orchestrator.calls == []


def test_maps_orchestrator_errors_to_safe_http_errors():
    orchestrator = FakeOrchestrator(error=OrchestratorError("CONVERSATION_NOT_FOUND", "Conversation not found", status_code=404))
    handler = _handler(orchestrator)

    status, payload = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body({"message": "hi", "conversation_id": CONVERSATION_ID}),
        )
    )

    assert status == 404
    assert payload == {"error": "Conversation not found", "code": "CONVERSATION_NOT_FOUND"}


def test_maps_unexpected_orchestrator_failure_without_stack_trace():
    orchestrator = FakeOrchestrator(error=RuntimeError("secret internal detail"))
    handler = _handler(orchestrator)

    status, payload = _run(
        handler.handle_turn(
            authorization=f"Bearer {TOKEN}",
            internal_secret=SECRET,
            body=_body({"message": "hi"}),
        )
    )

    assert status == 500
    assert payload == {"error": "Agent turn failed", "code": "AGENT_ERROR"}
    assert "secret internal detail" not in json.dumps(payload)


def test_create_server_requires_internal_secret():
    settings = _settings(agent_internal_secret=None)
    with pytest.raises(RuntimeError):
        create_server(settings, FakeOrchestrator())
