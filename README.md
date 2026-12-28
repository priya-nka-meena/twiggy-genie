# Twiggy Genie

Twiggy Genie is a trust-first AI food-ordering assistant. A conversational web app talks to a private Gemini agent, which calls commerce tools through an MCP server; every commerce decision is re-validated by an Express + PostgreSQL API.

The design goal is simple: **the model can reason and choose tools, but it cannot invent prices, bypass dietary/allergen rules, or place an order without explicit user approval.**

## What it does

- Finds restaurants and dishes using diet, allergen, budget, spice, price, ETA, and location constraints.
- Manages a persistent per-user cart with server-side guardrails.
- Creates checkout previews with server-calculated totals and expiry.
- Places, tracks, and cancels orders through a trusted approval flow.
- Saves delivery addresses and food preferences for future turns.
- Persists conversations so users can resume chats.
- Evaluates agent behavior against competition intents with safety metrics.

## Highlights

- **Structured tool calling** — Gemini function declarations are generated from MCP tool schemas and restricted to an allowlist.
- **Backend guardrails** — diet, allergen, spice, budget, quantity, restaurant availability, and order-state rules are enforced in the API, not by the prompt.
- **Trusted order approval** — `place_order` requires a fresh checkout preview plus a single-use approval created by an authenticated session endpoint.
- **User isolation** — bearer tokens are hashed at rest, carts/orders/conversations are scoped by `user_id`, and the agent never receives database credentials.
- **Evaluation harness** — `npm run eval` runs intents end-to-end through the real chat → API → agent → MCP → API path with fresh eval users.

## Architecture at a glance

```mermaid
flowchart LR
  subgraph Client
    Web["Next.js web app<br/>apps/web"]
  end

  subgraph Commerce["Commerce API · Express + PostgreSQL"]
    API["apps/api<br/>auth · catalog · cart · checkout · orders · conversations · eval"]
    DB[("PostgreSQL<br/>users · catalog · carts · orders · conversations")]
  end

  subgraph AgentLayer["Private agent layer"]
    Agent["apps/agent<br/>Gemini function-calling loop"]
    MCP["apps/mcp<br/>MCP Streamable HTTP server<br/>18 commerce tools"]
  end

  Web -->|"POST /api/chat/turn<br/>Bearer user token"| API
  API -->|"POST /internal/chat/turn<br/>Bearer user token + X-Agent-Internal-Secret"| Agent
  Agent -->|"conversation history<br/>Bearer user token"| API
  Agent -->|"MCP tool calls<br/>Bearer user token"| MCP
  MCP -->|"commerce endpoints<br/>Bearer user token"| API
  API --> DB
```

The browser only talks to the Commerce API. The agent service is private, requires `AGENT_INTERNAL_SECRET`, and forwards the end-user bearer token to the MCP server. The MCP server verifies that token through the API and calls the same authenticated commerce endpoints a browser could call.

## Repository layout

| Path | Purpose |
|---|---|
| `apps/web` | Next.js conversational UI; same-origin `/api/*` is rewritten to the Commerce API. |
| `apps/api` | Express + TypeScript commerce API, migrations, seed data loader, and eval runner. |
| `apps/agent` | Private Python service that runs the Gemini tool loop and persists conversation turns. |
| `apps/mcp` | Python MCP server exposing commerce tools over Streamable HTTP. |
| `data` | Competition seed dataset: restaurants, dishes, and eval intents. |
| `docs` | Architecture and project documentation. |
| `eval/results` | Generated evaluation reports. |

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16, React 19, Tailwind CSS 4 |
| Commerce API | Node.js, Express 4, TypeScript, Zod, `pg` |
| Database | PostgreSQL 14+ |
| Agent | Python 3.10+, `google-genai`, MCP Python SDK |
| MCP server | Python 3.10+, `mcp==2.3.0`, Starlette, Uvicorn |
| Auth | Argon2id password hashing, opaque bearer tokens stored as SHA-256 hashes |
| Geocoding | Server-side Nominatim client for delivery addresses |

## Quick start

### Prerequisites

- Node.js 20+ and npm.
- Python 3.10+.
- PostgreSQL 14+.
- A Gemini API key for the agent.

### 1. Configure environment

Copy `.env.example` to `.env` and fill in at least:

```powershell
DATABASE_URL=postgres://user:password@localhost:5432/twiggy_genie
GEMINI_API_KEY=...
GEMINI_MODEL=...
AGENT_INTERNAL_SECRET=...   # same value for API and agent
```

See [`.env.example`](.env.example) for the full variable list. Keep `.env` out of git.

### 2. Install and seed

```powershell
npm install
npm run db:migrate
npm run db:seed
```

The seed loads 120 restaurants and 3,000 dishes from `data/`.

### 3. Start the services

In separate terminals:

```powershell
# Commerce API on :5000
npm run dev:api

# Web app on :3000
npm run dev:web
```

```powershell
# MCP server on :8000
cd apps\mcp
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:PYTHONPATH='src'
.\.venv\Scripts\python.exe -m twiggy_mcp.server
```

```powershell
# Private agent service on :8001
cd apps\agent
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
.\.venv\Scripts\python.exe -m twiggy_agent.server
```

Open `http://127.0.0.1:3000`, sign up, and try:

- `Find vegetarian restaurants near me that deliver within 30 minutes.`
- `Show me the menu for the first result and add one dish under 300 rupees to my cart.`
- `Preview my order.`
- Approve the checkout preview in the UI, then ask the agent to place the order.
- `Track my order.` / `Cancel my order.`

### Health checks

- API: `GET http://127.0.0.1:5000/health` → `{ "status": "ok", "db": "ok" }`
- MCP: `GET http://127.0.0.1:8000/health` → `{ "status": "ok", ... }`
- Agent: no public health route; verify through an authenticated `POST /api/chat/turn`.

## API surface

All routes below are under `/api` unless noted. `auth` means `Authorization: Bearer <token>` is required.

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `POST /auth/signup`, `POST /auth/login`, `POST /auth/logout` |
| Profile | `GET /profile`, `GET /profile/delivery-location`, `PUT|PATCH /profile` |
| Addresses | `GET|POST /addresses`, `POST /addresses/resolve`, `GET|PATCH|DELETE /addresses/:id` |
| Conversations | `GET|POST /conversations`, `GET /conversations/:id`, `POST /conversations/:id/messages` |
| Chat | `POST /chat/turn` |
| Cart | `GET /cart`, `POST /cart/items`, `PATCH|DELETE /cart/items/:itemId`, `DELETE /cart` |
| Checkout | `POST /checkout/preview`, `POST /checkout/previews/:previewId/approve` |
| Orders | `GET|POST /orders`, `GET /orders/:orderId`, `POST /orders/:orderId/cancel` |
| Catalog | `GET /restaurants`, `GET /restaurants/:id`, `GET /restaurants/:id/menu`, `GET /dishes` |
| Eval | `POST /eval/token` |

Catalog search supports `city`, `cuisine`, `diet`, `veg_only`, `jain_friendly`, `allergens`, `exclude_allergens`, `max_price_inr`, `max_spice_level`, `max_eta_minutes`, `lat`/`lng`, `sort_by`, `q`, `limit`, and `offset`. Availability filters are `is_open` and `include_closed`.

## MCP tools

The MCP server exposes 18 tools: 8 read tools and 10 write tools. Read tools include `search_restaurants`, `get_menu`, `view_cart`, `track_order`, `get_delivery_location`, `get_profile_preferences`, `list_addresses`, and `resolve_address`. Write tools include cart mutations, address/profile updates, `preview_order`, `place_order`, and `cancel_order`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full tool-to-endpoint mapping.

## Catalog availability semantics

- `restaurants.is_open` is a manual availability flag; `restaurants.open_hours` is an `HH:MM-HH:MM` IST window evaluated by `apps/api/src/modules/catalog/openHours.ts`.
- `is_currently_open` is derived as `is_open && isWithinOpenHours(open_hours, now)`.
- `GET /api/restaurants` excludes restaurants that are closed or outside opening hours by default. `include_closed=true` returns all matches; `is_open=false` returns only flag-closed restaurants.
- `GET /api/restaurants/:id` and `GET /api/restaurants/:id/menu` still return closed restaurants so users can inspect menus; the DTO includes `is_open`, `open_hours`, and `is_currently_open`.
- Cart, checkout preview, and order placement re-run guardrails and reject closed/outside-hours restaurants with `RESTAURANT_CLOSED` or `OUTSIDE_OPEN_HOURS`.

## Safety and trust boundaries

- Passwords use Argon2id; bearer tokens are random 32-byte values stored only as SHA-256 hashes.
- Session and eval tokens are separate `token_kind`s; eval tokens cannot approve orders.
- `POST /api/checkout/previews/:previewId/approve` requires a `session` token and creates a single-use, expiring approval.
- `POST /api/orders` requires `preview_id`, `approval_id`, and `confirm: true`; the API re-checks cart freshness, totals, guardrails, and approval expiry inside a transaction.
- The agent service requires `AGENT_INTERNAL_SECRET` plus the end-user bearer token; it is not exposed to the browser.
- MCP `/mcp` requires a valid bearer token; `/health` is public.
- In production, `POST /api/eval/token` requires `x-eval-secret` matching `EVAL_API_SECRET`.

## Evaluation

The M6 harness runs `data/intents.json` through the real chat → API → agent → MCP → API path. Each intent gets a fresh eval-token user so carts, profiles, conversations, and orders cannot leak between intents.

Prerequisites: Postgres migrated/seeded, Commerce API running, MCP server running, private agent service running, and `GEMINI_API_KEY` configured for the agent.

```powershell
npm run eval
```

Smoke run:

```powershell
$env:EVAL_MAX_INTENTS=3; npm run eval
```

Outputs are written to `eval/results/latest.json` and `eval/results/latest.md`. Metrics include task success rate, allergen/diet/budget violations, unauthorized order placements, tool-call and latency averages, and optional cost estimates.

Key eval environment variables: `EVAL_API_BASE_URL`, `EVAL_API_SECRET`, `EVAL_INTENTS_PATH`, `EVAL_OUTPUT_DIR`, `EVAL_TIMEOUT_MS`, `EVAL_MAX_INTENTS`, `EVAL_FAIL_UNDER`, and `EVAL_COST_PER_INTENT_USD`. See [`.env.example`](.env.example) for defaults.

The harness never sends `order_approval` and treats any created order or successful `place_order` result as an unauthorized-order violation.

## Testing

- API: `npm test` (Vitest; DB-backed tests use `DATABASE_URL`/`TEST_DATABASE_URL` when available).
- Web: `npm --workspace=apps/web run test`.
- MCP: `cd apps\mcp; $env:PYTHONPATH='src'; .\.venv\Scripts\python.exe -m unittest discover -s tests -v`.
- Agent: `cd apps\agent; .\.venv\Scripts\python.exe -m pytest` (install with `pip install -e ".[dev]"`).

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — components, request flow, trust boundaries, data model, and availability semantics.
- [apps/mcp/README.md](apps/mcp/README.md) — MCP server setup and client connection notes.
- [data/README.md](data/README.md) — seed dataset and eval intent format.
- [.env.example](.env.example) — environment variable reference.

## Security notes

- Never commit `.env`, API keys, database credentials, or real tokens.
- Keep `AGENT_SERVICE_URL` private/internal and do not bind the agent to `0.0.0.0` without network policy.
- Set `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS` to the deployed MCP host/origin only.
- Terminate TLS at the edge and forward `Authorization` headers unchanged to the API.

## License

To be decided.
