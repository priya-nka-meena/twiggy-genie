import pytest

from twiggy_agent.config import load_settings


def test_load_settings_defaults(monkeypatch):
    for key in ("MCP_SERVER_URL", "MCP_CONNECT_TIMEOUT_SECONDS", "MCP_READ_TIMEOUT_SECONDS"):
        monkeypatch.delenv(key, raising=False)
    settings = load_settings()
    assert settings.mcp_server_url == "http://127.0.0.1:8000/mcp"
    assert settings.mcp_connect_timeout_seconds == 5.0
    assert settings.mcp_read_timeout_seconds == 30.0


def test_load_settings_env_override(monkeypatch):
    monkeypatch.setenv("MCP_SERVER_URL", "http://example.test/mcp")
    monkeypatch.setenv("MCP_CONNECT_TIMEOUT_SECONDS", "2.5")
    monkeypatch.setenv("MCP_READ_TIMEOUT_SECONDS", "12")
    settings = load_settings()
    assert settings.mcp_server_url == "http://example.test/mcp"
    assert settings.mcp_connect_timeout_seconds == 2.5
    assert settings.mcp_read_timeout_seconds == 12.0


@pytest.mark.parametrize("value", ["not-a-number", "0", "-1", "nan", "inf", "-inf"])
def test_load_settings_invalid_timeout_values_raise(monkeypatch, value):
    monkeypatch.setenv("MCP_READ_TIMEOUT_SECONDS", value)
    with pytest.raises(ValueError, match="MCP_READ_TIMEOUT_SECONDS"):
        load_settings()


def test_load_settings_invalid_connect_timeout_raises(monkeypatch):
    monkeypatch.setenv("MCP_CONNECT_TIMEOUT_SECONDS", "0")
    with pytest.raises(ValueError, match="MCP_CONNECT_TIMEOUT_SECONDS"):
        load_settings()
