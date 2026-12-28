from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any, Callable

from .config import AgentSettings
from .conversation_client import ConversationClient, ConversationClientError
from .gemini_agent import AgentError, GeminiAgent, TrustedOrderApproval
from .history_codec import payloads_to_contents


ConversationClientFactory = Callable[[str], ConversationClient]


class OrchestratorError(Exception):
    def __init__(self, code: str, message: str, *, status_code: int | None = None) -> None:
        self.code = code
        self.message = message
        self.status_code = status_code
        super().__init__(f"{code}: {message}")


@dataclass(frozen=True)
class OrchestratorTurnResult:
    conversation_id: str
    text: str
    tool_calls: list[dict[str, Any]]
    tool_results: list[dict[str, Any]]
    turns_used: int
    limit_exceeded: bool
    persisted_messages: int


class ConversationOrchestrator:
    """High-level chat-turn orchestrator.

    The caller supplies only the bearer token, an optional conversation id,
    and the user message. Conversation persistence, history restoration, and
    Gemini/MCP execution are handled here. The bearer token is used only for
    authenticated API/MCP calls and is never sent to Gemini.
    """

    def __init__(
        self,
        settings: AgentSettings,
        *,
        agent: Any | None = None,
        conversation_client_factory: ConversationClientFactory | None = None,
    ) -> None:
        self._settings = settings
        self._agent = agent if agent is not None else GeminiAgent(settings)
        self._conversation_client_factory = (
            conversation_client_factory or self._default_conversation_client_factory(settings)
        )

    @staticmethod
    def _default_conversation_client_factory(settings: AgentSettings) -> ConversationClientFactory:
        def factory(access_token: str) -> ConversationClient:
            return ConversationClient(
                settings.api_base_url,
                access_token,
                connect_timeout_seconds=settings.api_connect_timeout_seconds,
                read_timeout_seconds=settings.api_read_timeout_seconds,
            )

        return factory

    async def run_turn(
        self,
        access_token: str,
        user_message: str,
        *,
        conversation_id: str | None = None,
        title: str | None = None,
        order_approval: TrustedOrderApproval | None = None,
    ) -> OrchestratorTurnResult:
        self._validate_inputs(access_token, user_message, conversation_id, title, order_approval)
        client = self._conversation_client_factory(access_token)

        if conversation_id is None:
            created = await self._call_conversation(client.create_conversation(title))
            conversation_id = self._require_conversation_id(created.get("id"))
            history: list[Any] = []
        else:
            data = await self._call_conversation(client.get_conversation(conversation_id))
            conversation = data.get("conversation") if isinstance(data, dict) else None
            if not isinstance(conversation, dict):
                raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid response")
            conversation_id = self._require_conversation_id(conversation.get("id"))
            messages = data.get("messages")
            if not isinstance(messages, list):
                raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid response")
            history = self._restore_history(messages)

        turn = await self._run_agent(user_message, access_token, history, order_approval)
        appended = await self._call_conversation(client.append_messages(conversation_id, turn.contents))
        persisted_messages = self._persisted_message_count(appended, turn.contents)

        return OrchestratorTurnResult(
            conversation_id=conversation_id,
            text=turn.text,
            tool_calls=list(turn.tool_calls),
            tool_results=self._extract_tool_results(turn.contents),
            turns_used=turn.turns_used,
            limit_exceeded=turn.limit_exceeded,
            persisted_messages=persisted_messages,
        )

    @staticmethod
    def _validate_inputs(
        access_token: str,
        user_message: str,
        conversation_id: str | None,
        title: str | None,
        order_approval: TrustedOrderApproval | None,
    ) -> None:
        if not isinstance(access_token, str) or not access_token.strip():
            raise OrchestratorError("AUTH_REQUIRED", "A user bearer token is required")
        if not isinstance(user_message, str) or not user_message.strip():
            raise OrchestratorError("INVALID_ARGUMENTS", "user_message must be a non-empty string")
        if conversation_id is not None:
            if not isinstance(conversation_id, str) or not conversation_id.strip():
                raise OrchestratorError("INVALID_ARGUMENTS", "conversation_id must be a non-empty string when provided")
            try:
                uuid.UUID(conversation_id.strip())
            except ValueError as exc:
                raise OrchestratorError("INVALID_ARGUMENTS", "conversation_id must be a UUID") from exc
        if title is not None and (not isinstance(title, str) or not title.strip()):
            raise OrchestratorError("INVALID_ARGUMENTS", "title must be a non-empty string when provided")
        if order_approval is not None and (
            not isinstance(order_approval, TrustedOrderApproval)
            or not isinstance(order_approval.approval_id, str)
            or not order_approval.approval_id.strip()
            or not isinstance(order_approval.preview_id, str)
            or not order_approval.preview_id.strip()
            or not isinstance(order_approval.high_value_acknowledged, bool)
        ):
            raise OrchestratorError("INVALID_ARGUMENTS", "order_approval must be a TrustedOrderApproval")

    @staticmethod
    def _require_conversation_id(value: Any) -> str:
        if not isinstance(value, str) or not value.strip():
            raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid conversation id")
        return value.strip()

    @staticmethod
    def _ordered_payloads(messages: list[Any]) -> list[dict[str, Any]]:
        payloads: list[dict[str, Any]] = []
        seqs: list[int | None] = []
        for message in messages:
            if not isinstance(message, dict):
                raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid message")
            payload = message.get("payload")
            if not isinstance(payload, dict):
                raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid message payload")
            payloads.append(payload)
            seq = message.get("seq")
            seqs.append(seq if isinstance(seq, int) and not isinstance(seq, bool) else None)

        if payloads and all(seq is not None for seq in seqs):
            order = sorted(range(len(payloads)), key=lambda index: seqs[index])
            return [payloads[index] for index in order]
        return payloads

    @classmethod
    def _restore_history(cls, messages: list[Any]) -> list[Any]:
        payloads = cls._ordered_payloads(messages)
        try:
            return payloads_to_contents(payloads)
        except ValueError as exc:
            raise OrchestratorError("INVALID_HISTORY", "Stored conversation history is invalid") from exc

    async def _run_agent(
        self,
        user_message: str,
        access_token: str,
        history: list[Any],
        order_approval: TrustedOrderApproval | None,
    ) -> Any:
        try:
            return await self._agent.run(
                user_message,
                access_token,
                history=history,
                order_approval=order_approval,
            )
        except AgentError as exc:
            raise OrchestratorError(exc.code, exc.message) from exc
        except OrchestratorError:
            raise
        except Exception as exc:
            raise OrchestratorError("AGENT_ERROR", "Agent turn failed") from exc

    @staticmethod
    async def _call_conversation(awaitable: Any) -> dict[str, Any]:
        try:
            result = await awaitable
        except ConversationClientError as exc:
            raise OrchestratorError(exc.code, exc.message, status_code=exc.status_code) from exc
        if not isinstance(result, dict):
            raise OrchestratorError("INVALID_RESPONSE", "Conversation API returned an invalid response")
        return result

    @staticmethod
    def _persisted_message_count(appended: dict[str, Any], contents: list[dict[str, Any]]) -> int:
        messages = appended.get("messages")
        if isinstance(messages, list):
            return len(messages)
        return len(contents)

    @staticmethod
    def _extract_tool_results(contents: list[dict[str, Any]]) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for content in contents:
            if not isinstance(content, dict):
                continue
            parts = content.get("parts")
            if not isinstance(parts, list):
                continue
            for part in parts:
                if not isinstance(part, dict):
                    continue
                function_response = part.get("function_response")
                if not isinstance(function_response, dict):
                    continue
                name = function_response.get("name")
                if isinstance(name, str) and name:
                    results.append({"name": name, "response": function_response.get("response")})
        return results
