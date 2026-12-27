# Deployment Guide

Twiggy Genie is a polyglot monorepo. There is no single bundled deploy artifact yet; deploy the services below and wire them with the environment variables in `.env.example`.

## Prerequisites

- Node.js 20+ and npm.
- Python 3.10+ for `apps/mcp` and `apps/agent`.
- PostgreSQL 14+.
- A Gemini API key for the agent.

## Local run

```powershell
npm install
cd apps\api; npm install; cd ..\..
cd apps\web; npm install; cd ..\..
cd apps\mcp; python -m venv .venv; .\.venv\Scripts\python.exe -m pip install -r requirements.txt; cd ..\..
cd apps\agent; python -m venv .venv; .\.venv\Scripts\python.exe -m pip install -e .; cd ..\..
```

Configure root `.env` from `.env.example`, then:

```powershell
npm run db:migrate
npm run db:seed
npm run dev:api      # Commerce API on :5000
npm --workspace=apps/web run dev   # Web on :3000
cd apps\mcp; $env:PYTHONPATH='src'; .\.venv\Scripts\python.exe -m twiggy_mcp.server
cd ..\agent; .\.venv\Scripts\python.exe -m twiggy_agent.server
```

Health checks:

- API: `GET http://127.0.0.1:5000/health` → `{ "status": "ok", "db": "ok" }`
- MCP: `GET http://127.0.0.1:8000/health` → `{ "status": "ok", ... }`
- Agent: no public health route; verify through an authenticated `POST /api/chat/turn`.

## Production checklist

- Set `NODE_ENV=production` for the API.
- Set a strong `DATABASE_URL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, and `AGENT_INTERNAL_SECRET`.
- Use the **same** `AGENT_INTERNAL_SECRET` for the API and agent. Rotate it by updating both services and restarting them together.
- Keep `AGENT_SERVICE_URL` private/internal (for example `http://agent.internal:8001`). Do not expose the agent port publicly.
- Set `AGENT_HOST=127.0.0.1` or an internal interface; do not bind the agent to `0.0.0.0` unless it is protected by network policy.
- Set `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS` to the deployed MCP host/origin only.
- Set `COMMERCE_API_BASE_URL` to the API origin without `/api`.
- Set `EVAL_API_SECRET` if the eval token endpoint must remain available in production; otherwise leave it unset so `/api/eval/token` is disabled.
- Configure `GEOCODING_USER_AGENT` with a real contact identifier for production geocoding.
- Terminate TLS at the edge and forward `Authorization` headers unchanged to the API.

## Verification

After deploy, verify:

1. `GET /health` on the API returns `db: ok`.
2. `GET /health` on MCP returns `status: ok`.
3. Signup/login works in the web app.
4. A chat turn returns text and persisted messages.
5. `npm run eval` or a smoke run (`$env:EVAL_MAX_INTENTS=3; npm run eval`) completes through the real agent path.

Do not commit `.env` or real credentials. Use the platform secret manager for production values.
