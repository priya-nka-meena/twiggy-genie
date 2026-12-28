from __future__ import annotations

import asyncio
import hmac
import json
import uuid
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from .config import AgentSettings, load_settings
from .gemini_agent import TrustedOrderApproval
from .orchestrator import ConversationOrchestrator, OrchestratorError, OrchestratorTurnResult


TURN_PATH = "/internal/chat/turn"
_ALLOWED_BODY_KEYS = {"message", "conversation_id", "order_approval"}


class AgentTurnHandler:
    """Private request handler for the internal agent chat-turn endpoint."""

    def __init__(self, orchestrator: ConversationOrchestrator, internal_secret: str) -> None:
        self._orchestrator = orchestrator
        self._internal_secret = internal_secret

    @staticmethod
    def _bearer_token(authorization: str | None) -> str | None:
        if not authorization:
            return None
        parts = authorization.strip().split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
            return None
        return parts[1].strip()

    def _secret_ok(self, provided: str | None) -> bool:
        if not provided:
            return False
        return hmac.compare_digest(provided, self._internal_secret)

    @staticmethod
    def _error(status_code: int, code: str, message: str) -> tuple[int, dict[str, Any]]:
        return status_code, {"error": message, "code": code}

    @staticmethod
    def _parse_order_approval(value: Any) -> TrustedOrderApproval | tuple[int, dict[str, Any]] | None:
        if value is None:
            return None
        allowed_keys = {"preview_id", "approval_id", "high_value_acknowledged"}
        if (
            not isinstance(value, dict)
            or not {"preview_id", "approval_id"} <= set(value)
            or not set(value) <= allowed_keys
        ):
            return AgentTurnHandler._error(
                400,
                "INVALID_ARGUMENTS",
                "order_approval must contain preview_id and approval_id with optional high_value_acknowledged",
            )
        preview_id = value.get("preview_id")
        approval_id = value.get("approval_id")
        if not isinstance(preview_id, str) or not isinstance(approval_id, str):
            return AgentTurnHandler._error(
                400,
                "INVALID_ARGUMENTS",
                "order_approval preview_id and approval_id must be strings",
            )
        if "high_value_acknowledged" in value and value.get("high_value_acknowledged") is not True:
            return AgentTurnHandler._error(
                400,
                "INVALID_ARGUMENTS",
                "order_approval high_value_acknowledged must be true when provided",
            )
        try:
            normalized_preview = str(uuid.UUID(preview_id.strip()))
            normalized_approval = str(uuid.UUID(approval_id.strip()))
        except (ValueError, AttributeError):
            return AgentTurnHandler._error(
                400,
                "INVALID_ARGUMENTS",
                "order_approval preview_id and approval_id must be UUIDs",
            )
        return TrustedOrderApproval(
            approval_id=normalized_approval,
            preview_id=normalized_preview,
            high_value_acknowledged="high_value_acknowledged" in value,
        )

    @staticmethod
    def _orchestrator_status(exc: OrchestratorError) -> int:
        if exc.status_code is not None:
            return exc.status_code
        if exc.code == "AUTH_REQUIRED":
            return 401
        if exc.code in {"INVALID_ARGUMENTS", "INVALID_REQUEST"}:
            return 400
        return 502

    async def handle_turn(
        self,
        *,
        authorization: str | None,
        internal_secret: str | None,
        body: bytes,
    ) -> tuple[int, dict[str, Any]]:
        if not self._secret_ok(internal_secret):
            return self._error(403, "INTERNAL_AUTH_REQUIRED", "Forbidden")

        access_token = self._bearer_token(authorization)
        if access_token is None:
            return self._error(401, "AUTH_REQUIRED", "Authentication required")

        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception:
            return self._error(400, "INVALID_REQUEST", "Invalid request body")
        if not isinstance(payload, dict):
            return self._error(400, "INVALID_REQUEST", "Invalid request body")
        if any(key not in _ALLOWED_BODY_KEYS for key in payload):
            return self._error(400, "INVALID_REQUEST", "Invalid request body")

        message = payload.get("message")
        conversation_id = payload.get("conversation_id")
        if not isinstance(message, str) or not message.strip():
            return self._error(400, "INVALID_ARGUMENTS", "message must be a non-empty string")
        if conversation_id is not None and not isinstance(conversation_id, str):
            return self._error(400, "INVALID_ARGUMENTS", "conversation_id must be a string when provided")

        order_approval = self._parse_order_approval(payload.get("order_approval"))
        if isinstance(order_approval, tuple):
            return order_approval

        try:
            result = await self._orchestrator.run_turn(
                access_token,
                message,
                conversation_id=conversation_id,
                order_approval=order_approval,
            )
        except OrchestratorError as exc:
            return self._error(self._orchestrator_status(exc), exc.code, exc.message)
        except Exception:
            return self._error(500, "AGENT_ERROR", "Agent turn failed")

        if not isinstance(result, OrchestratorTurnResult):
            return self._error(500, "AGENT_ERROR", "Agent turn failed")
        return 200, asdict(result)


class AgentHTTPServer(ThreadingHTTPServer):
    orchestrator_handler: AgentTurnHandler
    max_body_bytes: int


class _AgentRequestHandler(BaseHTTPRequestHandler):
    server: AgentHTTPServer

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
        if self.path != TURN_PATH:
            self._send_json(404, {"error": "Not found", "code": "NOT_FOUND"})
            return

        content_length = self._content_length()
        if content_length is None:
            self._send_json(400, {"error": "Invalid request body", "code": "INVALID_REQUEST"})
            return
        if content_length > self.server.max_body_bytes:
            self._send_json(413, {"error": "Payload too large", "code": "PAYLOAD_TOO_LARGE"})
            return

        body = self.rfile.read(content_length) if content_length > 0 else b""
        status, payload = asyncio.run(
            self.server.orchestrator_handler.handle_turn(
                authorization=self.headers.get("Authorization"),
                internal_secret=self.headers.get("X-Agent-Internal-Secret"),
                body=body,
            )
        )
        self._send_json(status, payload)

    def _content_length(self) -> int | None:
        raw = self.headers.get("Content-Length")
        if raw is None:
            return None
        try:
            value = int(raw)
        except ValueError:
            return None
        return value if value >= 0 else None

    def _send_json(self, status_code: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - stdlib API
        return


def create_server(settings: AgentSettings, orchestrator: ConversationOrchestrator | None = None) -> AgentHTTPServer:
    if not settings.agent_internal_secret:
        raise RuntimeError("AGENT_INTERNAL_SECRET is required for the agent service")
    resolved_orchestrator = orchestrator or ConversationOrchestrator(settings)
    server = AgentHTTPServer((settings.agent_host, settings.agent_port), _AgentRequestHandler)
    server.orchestrator_handler = AgentTurnHandler(resolved_orchestrator, settings.agent_internal_secret)
    server.max_body_bytes = settings.agent_max_body_bytes
    return server


def run_server(settings: AgentSettings | None = None) -> None:
    resolved = settings or load_settings()
    server = create_server(resolved)
    print(f"Twiggy Genie agent service listening on {resolved.agent_host}:{resolved.agent_port}")
    try:
        server.serve_forever()
    finally:
        server.server_close()


def main() -> None:
    run_server()


if __name__ == "__main__":
    main()
