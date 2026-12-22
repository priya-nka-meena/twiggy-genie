# Twiggy Genie MCP Server

Minimal Python MCP server skeleton using the official `mcp` Python SDK and **Streamable HTTP** transport.

## Local Setup

```powershell
cd apps\mcp
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

## Run Locally

```powershell
$env:PYTHONPATH = "src"
uvicorn twiggy_mcp.server:app --host 127.0.0.1 --port 8000
```

Endpoints:
- Health check: `GET http://127.0.0.1:8000/health` (public)
- Streamable HTTP MCP endpoint: `http://127.0.0.1:8000/mcp` (requires bearer auth)

## Authentication

The MCP endpoint requires a Twiggy Genie bearer token. The server verifies tokens by calling `GET {COMMERCE_API_BASE_URL}/api/profile` with the caller's `Authorization: Bearer <token>` header unchanged. A `200` response maps to an MCP `AccessToken` whose `subject` is the Express `user.id`; `401`/`403` responses reject the token. Missing, malformed, invalid, expired, and revoked tokens are rejected by the SDK bearer middleware before tools run. `/health` remains public.

The MCP adapter is intentionally thin: Express remains the source of truth for authentication, authorization, guardrails, and commerce rules.

## Connect with MCP Inspector

1. Start the MCP server locally on port `8000`.
2. Launch MCP Inspector:
   ```powershell
   npx @modelcontextprotocol/inspector
   ```
3. In the Inspector UI:
   - **Transport Type:** `Streamable HTTP`
   - **URL:** `http://127.0.0.1:8000/mcp`
   - Click **Connect** to complete the MCP `initialize` handshake.

## Environment Variables

Configured via root `.env` (see `.env.example`):
- `MCP_HOST` (default `127.0.0.1`)
- `MCP_PORT` (default `8000`)
- `MCP_ALLOWED_HOSTS` (default `127.0.0.1:*,localhost:*`)
- `MCP_ALLOWED_ORIGINS` (default `http://127.0.0.1:*,http://localhost:*`)
- `COMMERCE_API_BASE_URL` (default `http://localhost:5000`; Express origin, no `/api` suffix)
- `COMMERCE_API_TIMEOUT_SECONDS` (default `10`)
- `MCP_ISSUER_URL` (default `http://127.0.0.1:8000`; SDK-required placeholder, not used for token verification)

Never commit real tokens or credentials. Obtain a session token from `POST /api/auth/login` or `POST /api/auth/signup` and send it as `Authorization: Bearer <token>`.

## Tests

```powershell
cd apps\mcp
$env:PYTHONPATH = "src"
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## MCP SDK Version

Pinned to `mcp==2.3.0` in `requirements.txt` and `pyproject.toml`. This matches the installed SDK v2 APIs used here: `mcp.server.mcpserver.MCPServer`, `mcp.server.auth.settings.AuthSettings`, `mcp.server.auth.provider.AccessToken`, and `mcp.server.auth.middleware.bearer_auth.BearerAuthBackend`.
