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
- Health check: `GET http://127.0.0.1:8000/health`
- Streamable HTTP MCP endpoint: `http://127.0.0.1:8000/mcp`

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
- `COMMERCE_API_BASE_URL` (default `http://localhost:5000`)
