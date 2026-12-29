import math
import os
from dataclasses import dataclass, field
from pathlib import Path


def _find_dotenv_path() -> Path | None:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / ".env"
        if candidate.is_file():
            return candidate
    return None


try:
    from dotenv import load_dotenv

    _dotenv_path = _find_dotenv_path()
    if _dotenv_path is not None:
        load_dotenv(dotenv_path=str(_dotenv_path))
    else:
        load_dotenv()
except Exception:  # pragma: no cover - dotenv is optional at runtime
    pass


@dataclass(frozen=True)
class AgentSettings:
    mcp_server_url: str
    mcp_connect_timeout_seconds: float
    mcp_read_timeout_seconds: float
    gemini_api_key: str | None = field(default=None, repr=False)
    gemini_model: str = ""
    # Per-request Gemini HTTP timeout in seconds; converted to milliseconds for the SDK.
    gemini_timeout_seconds: float = 30.0
    max_model_turns: int = 6
    max_tool_calls: int = 8
    max_function_calls_per_turn: int = 2
    api_base_url: str = "http://127.0.0.1:5000"
    api_connect_timeout_seconds: float = 5.0
    api_read_timeout_seconds: float = 30.0
    agent_internal_secret: str | None = field(default=None, repr=False)
    agent_host: str = "127.0.0.1"
    agent_port: int = 8001
    agent_max_body_bytes: int = 65536


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive finite number of seconds") from exc
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{name} must be a positive finite number of seconds (got {raw!r})")
    return value


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive integer") from exc
    if value <= 0:
        raise ValueError(f"{name} must be a positive integer (got {raw!r})")
    return value


def load_settings() -> AgentSettings:
    max_model_turns = _env_int("MAX_MODEL_TURNS", 6)
    max_tool_calls = _env_int("MAX_TOOL_CALLS", 8)
    max_function_calls_per_turn = _env_int("MAX_FUNCTION_CALLS_PER_TURN", 2)
    if max_function_calls_per_turn > max_tool_calls:
        raise ValueError("MAX_FUNCTION_CALLS_PER_TURN must be less than or equal to MAX_TOOL_CALLS")
    return AgentSettings(
        mcp_server_url=os.environ.get("MCP_SERVER_URL", "http://127.0.0.1:8000/mcp"),
        mcp_connect_timeout_seconds=_env_float("MCP_CONNECT_TIMEOUT_SECONDS", 5.0),
        mcp_read_timeout_seconds=_env_float("MCP_READ_TIMEOUT_SECONDS", 30.0),
        gemini_api_key=(os.environ.get("GEMINI_API_KEY") or "").strip() or None,
        gemini_model=(os.environ.get("GEMINI_MODEL") or "").strip(),
        gemini_timeout_seconds=_env_float("GEMINI_TIMEOUT_SECONDS", 30.0),
        max_model_turns=max_model_turns,
        max_tool_calls=max_tool_calls,
        max_function_calls_per_turn=max_function_calls_per_turn,
        api_base_url=(os.environ.get("API_BASE_URL") or "http://127.0.0.1:5000").strip().rstrip("/"),
        api_connect_timeout_seconds=_env_float("API_CONNECT_TIMEOUT_SECONDS", 5.0),
        api_read_timeout_seconds=_env_float("API_READ_TIMEOUT_SECONDS", 30.0),
        agent_internal_secret=(os.environ.get("AGENT_INTERNAL_SECRET") or "").strip() or None,
        agent_host=(os.environ.get("AGENT_HOST") or "127.0.0.1").strip(),
        agent_port=_env_int("AGENT_PORT", 8001),
        agent_max_body_bytes=_env_int("AGENT_MAX_BODY_BYTES", 65536),
    )
