from dataclasses import dataclass
import os
from pathlib import Path
from dotenv import load_dotenv


def _load_root_env() -> None:
    current = Path(__file__).resolve()
    for parent in current.parents:
        try:
            if (parent / "package.json").is_file() and (parent / "data").is_dir():
                env_path = parent / ".env"
                if env_path.is_file():
                    load_dotenv(env_path)
                break
        except OSError:
            break


def _split_csv(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass(frozen=True)
class McpSettings:
    host: str
    port: int
    allowed_hosts: list[str]
    allowed_origins: list[str]
    commerce_api_base_url: str
    commerce_api_timeout_seconds: float
    mcp_issuer_url: str


def load_settings() -> McpSettings:
    _load_root_env()
    return McpSettings(
        host=os.getenv("MCP_HOST", "127.0.0.1"),
        port=int(os.getenv("MCP_PORT", "8000")),
        allowed_hosts=_split_csv(os.getenv("MCP_ALLOWED_HOSTS", "127.0.0.1:*,localhost:*")),
        allowed_origins=_split_csv(
            os.getenv("MCP_ALLOWED_ORIGINS", "http://127.0.0.1:*,http://localhost:*")
        ),
        commerce_api_base_url=os.getenv("COMMERCE_API_BASE_URL", "http://localhost:5000"),
        commerce_api_timeout_seconds=float(os.getenv("COMMERCE_API_TIMEOUT_SECONDS", "10")),
        mcp_issuer_url=os.getenv("MCP_ISSUER_URL", "http://127.0.0.1:8000"),
    )
