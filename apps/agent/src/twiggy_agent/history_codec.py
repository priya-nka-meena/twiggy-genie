from __future__ import annotations

from typing import Any

from google.genai import types


def _to_plain(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _to_plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_plain(item) for item in value]

    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        try:
            return model_dump(mode="json", exclude_none=True)
        except TypeError:
            try:
                return model_dump(mode="json")
            except Exception:
                pass

    if hasattr(value, "__dict__"):
        return {
            key: _to_plain(item)
            for key, item in vars(value).items()
            if not key.startswith("_")
        }
    return value


def content_to_payload(content: Any) -> dict[str, Any]:
    plain = _to_plain(content)
    if not isinstance(plain, dict):
        raise ValueError("Gemini content must serialize to an object")

    try:
        normalized = types.Content.model_validate(plain)
    except Exception as exc:
        raise ValueError("Invalid Gemini content") from exc

    payload = normalized.model_dump(mode="json", exclude_none=True)
    if payload.get("role") not in ("user", "model"):
        raise ValueError("Gemini content role must be 'user' or 'model'")
    parts = payload.get("parts")
    if not isinstance(parts, list) or not parts:
        raise ValueError("Gemini content must include at least one part")
    return payload


def payload_to_content(payload: Any) -> types.Content:
    if not isinstance(payload, dict):
        raise ValueError("Stored Gemini content payload must be an object")

    try:
        content = types.Content.model_validate(payload)
    except Exception as exc:
        raise ValueError("Invalid stored Gemini content payload") from exc

    if getattr(content, "role", None) not in ("user", "model"):
        raise ValueError("Stored Gemini content role must be 'user' or 'model'")
    if not getattr(content, "parts", None):
        raise ValueError("Stored Gemini content must include at least one part")
    return content


def contents_to_payloads(contents: list[Any]) -> list[dict[str, Any]]:
    return [content_to_payload(content) for content in contents]


def payloads_to_contents(payloads: list[Any]) -> list[types.Content]:
    return [payload_to_content(payload) for payload in payloads]
