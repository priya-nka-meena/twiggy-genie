import pytest

from twiggy_agent.config import load_settings


def test_load_settings_defaults(monkeypatch):
    for key in (
        "MCP_SERVER_URL",
        "MCP_CONNECT_TIMEOUT_SECONDS",
        "MCP_READ_TIMEOUT_SECONDS",
        "GEMINI_API_KEY",
        "GEMINI_MODEL",
        "GEMINI_TIMEOUT_SECONDS",
        "MAX_MODEL_TURNS",
        "MAX_TOOL_CALLS",
        "MAX_FUNCTION_CALLS_PER_TURN",
        "API_BASE_URL",
        "API_CONNECT_TIMEOUT_SECONDS",
        "API_READ_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(key, raising=False)
    settings = load_settings()
    assert settings.mcp_server_url == "http://127.0.0.1:8000/mcp"
    assert settings.mcp_connect_timeout_seconds == 5.0
    assert settings.mcp_read_timeout_seconds == 30.0
    assert settings.gemini_api_key is None
    assert settings.gemini_model == ""
    assert settings.gemini_timeout_seconds == 30.0
    assert settings.max_model_turns == 6
    assert settings.max_tool_calls == 8
    assert settings.max_function_calls_per_turn == 2
    assert settings.api_base_url == "http://127.0.0.1:5000"
    assert settings.api_connect_timeout_seconds == 5.0
    assert settings.api_read_timeout_seconds == 30.0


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


def test_load_settings_gemini_and_limits_override(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-test-model")
    monkeypatch.setenv("MAX_MODEL_TURNS", "3")
    monkeypatch.setenv("MAX_TOOL_CALLS", "5")
    monkeypatch.setenv("MAX_FUNCTION_CALLS_PER_TURN", "2")
    settings = load_settings()
    assert settings.gemini_api_key == "test-key"
    assert settings.gemini_model == "gemini-test-model"
    assert settings.max_model_turns == 3
    assert settings.max_tool_calls == 5
    assert settings.max_function_calls_per_turn == 2


def test_load_settings_gemini_timeout_override(monkeypatch):
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", "12.5")
    settings = load_settings()
    assert settings.gemini_timeout_seconds == 12.5


@pytest.mark.parametrize("value", ["not-a-number", "0", "-1", "nan", "inf", "-inf"])
def test_load_settings_invalid_gemini_timeout_raises(monkeypatch, value):
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", value)
    with pytest.raises(ValueError, match="GEMINI_TIMEOUT_SECONDS"):
        load_settings()


def test_load_settings_api_override(monkeypatch):
    monkeypatch.setenv("API_BASE_URL", "http://api.test/")
    monkeypatch.setenv("API_CONNECT_TIMEOUT_SECONDS", "2.5")
    monkeypatch.setenv("API_READ_TIMEOUT_SECONDS", "12")
    settings = load_settings()
    assert settings.api_base_url == "http://api.test"
    assert settings.api_connect_timeout_seconds == 2.5
    assert settings.api_read_timeout_seconds == 12.0


def test_gemini_api_key_not_in_repr(monkeypatch):
    for key in ("MAX_MODEL_TURNS", "MAX_TOOL_CALLS", "MAX_FUNCTION_CALLS_PER_TURN"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "super-secret-key")
    settings = load_settings()
    assert settings.gemini_api_key == "super-secret-key"
    assert "super-secret-key" not in repr(settings)


@pytest.mark.parametrize("env_var", ["MAX_MODEL_TURNS", "MAX_TOOL_CALLS", "MAX_FUNCTION_CALLS_PER_TURN"])
@pytest.mark.parametrize("value", ["0", "-1", "2.5", "abc", "nan", "inf"])
def test_load_settings_invalid_limits_raise(monkeypatch, env_var, value):
    monkeypatch.setenv(env_var, value)
    with pytest.raises(ValueError, match=env_var):
        load_settings()


def test_function_calls_per_turn_cannot_exceed_tool_calls(monkeypatch):
    monkeypatch.setenv("MAX_TOOL_CALLS", "2")
    monkeypatch.setenv("MAX_FUNCTION_CALLS_PER_TURN", "3")
    with pytest.raises(ValueError, match="MAX_FUNCTION_CALLS_PER_TURN"):
        load_settings()


def test_load_settings_agent_internal_secret_override(monkeypatch):
    monkeypatch.setenv("AGENT_INTERNAL_SECRET", "  rotated-secret  ")
    settings = load_settings()
    assert settings.agent_internal_secret == "rotated-secret"
    assert "rotated-secret" not in repr(settings)


def test_load_settings_agent_internal_secret_is_optional(monkeypatch):
    monkeypatch.delenv("AGENT_INTERNAL_SECRET", raising=False)
    assert load_settings().agent_internal_secret is None
