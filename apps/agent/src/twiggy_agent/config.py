import math
import os
from dataclasses import dataclass

try:
    from dotenv import load_dotenv

    load_dotenv()
except Exception:  # pragma: no cover - dotenv is optional at runtime
    pass


@dataclass(frozen=True)
class AgentSettings:
    mcp_server_url: str
    mcp_connect_timeout_seconds: float
    mcp_read_timeout_seconds: float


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


def load_settings() -> AgentSettings:
    return AgentSettings(
        mcp_server_url=os.environ.get("MCP_SERVER_URL", "http://127.0.0.1:8000/mcp"),
        mcp_connect_timeout_seconds=_env_float("MCP_CONNECT_TIMEOUT_SECONDS", 5.0),
        mcp_read_timeout_seconds=_env_float("MCP_READ_TIMEOUT_SECONDS", 30.0),
    )
