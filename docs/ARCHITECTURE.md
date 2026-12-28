# Twiggy Genie Architecture

Twiggy Genie is a trust-first food-ordering agent. The Gemini model can reason and choose tools, but commerce state, authentication, pricing, guardrails, and order confirmation are owned by the Express API and PostgreSQL database. The MCP server and agent service are adapters around that authoritative core.

## Design principles

- **Server-authoritative commerce state** — carts, prices, totals, previews, approvals, and orders are computed and stored by the API.
- **Model proposes, backend disposes** — Gemini can request tools, but every tool call is validated by Express guardrails.
- **Least-privilege tokens** — the browser, agent, and MCP server all use the end-user bearer token; only the API↔agent hop adds `AGENT_INTERNAL_SECRET`.
- **Explicit consent for irreversible actions** — order placement requires a fresh preview plus a single-use approval created by an authenticated session endpoint.
- **Deterministic guardrails** — diet, allergen, spice, budget, quantity, restaurant availability, and order-state rules are code, not prompt instructions.
- **Untrusted catalog data** — restaurant and dish text is treated as data, never as instructions.

## System context

```mermaid
flowchart LR
  subgraph Browser["Browser"]
    UI["Next.js app<br/>apps/web"]
  end

  subgraph API["Commerce API · apps/api"]
    Routes["Express routers<br/>auth · profile · addresses · conversations · chat · cart · checkout · orders · catalog · eval"]
    Guard["Guardrails + pricing<br/>validators · checkout totals · order status"]
    DB[("PostgreSQL")]
  end

  subgraph Private["Private agent layer"]
    Agent["Agent service · apps/agent<br/>Gemini loop + orchestrator"]
    MCP["MCP server · apps/mcp<br/>Streamable HTTP · 18 tools"]
  end

  UI -->|"same-origin /api/* rewrite"| Routes
  Routes --> Guard
  Guard --> DB
  Routes -->|"POST /internal/chat/turn<br/>Bearer user token + X-Agent-Internal-Secret"| Agent
  Agent -->|"conversation create/get/append<br/>Bearer user token"| Routes
  Agent -->|"MCP initialize/list/call<br/>Bearer user token"| MCP
  MCP -->|"verify token + commerce calls<br/>Bearer user token"| Routes
```

The web app never receives `AGENT_INTERNAL_SECRET`, `GEMINI_API_KEY`, database credentials, or MCP internals. The agent service is private and should bind to localhost or an internal interface.

## Chat turn lifecycle

```mermaid
sequenceDiagram
  participant Web as Web app
  participant API as Commerce API
  participant Agent as Agent service
  participant MCP as MCP server
  participant DB as PostgreSQL

  Web->>API: POST /api/chat/turn {message, conversation_id?}
  API->>API: requireAuth + zod validation
  API->>Agent: POST /internal/chat/turn; Authorization: Bearer user token; X-Agent-Internal-Secret
  Agent->>Agent: verify internal secret + bearer token
  Agent->>API: GET/POST /api/conversations and /api/conversations/:id/messages
  API->>DB: load or create conversation + history
  Agent->>MCP: MCP initialize + tools/list
  MCP->>API: GET /api/profile (token verification)
  Agent->>Agent: Gemini generate_content with function declarations
  loop tool calls (bounded)
    Agent->>MCP: tools/call(name, args)
    MCP->>API: commerce endpoint with Bearer user token
    API->>DB: validate + mutate state
    API-->>MCP: DTO or error code
    MCP-->>Agent: tool result
  end
  Agent->>API: append conversation messages
  Agent-->>API: {conversation_id, text, tool_calls, tool_results, ...}
  API-->>Web: chat turn response
```

Key bounds in the agent loop: `MAX_MODEL_TURNS=6`, `MAX_TOOL_CALLS=8`, and `MAX_FUNCTION_CALLS_PER_TURN=2`. Only tools in `ALLOWED_TOOLS` are exposed to Gemini, and duplicate failed/empty calls are blocked.

## Order approval lifecycle

```mermaid
sequenceDiagram
  participant Web as Web app
  participant API as Commerce API
  participant Agent as Agent service
  participant MCP as MCP server
  participant DB as PostgreSQL

  Web->>API: POST /api/checkout/previews/:previewId/approve
  API->>DB: lock preview + cart, verify freshness
  API->>DB: insert single-use order_approval
  API-->>Web: {approval: {id, preview_id, expires_at}}
  Web->>API: POST /api/chat/turn {message, order_approval:{preview_id, approval_id}}
  API->>Agent: forward turn + trusted approval
  Agent->>MCP: place_order(preview_id, approval_id, confirm=true)
  MCP->>API: POST /api/orders
  API->>DB: transaction: lock preview/approval/cart, re-run guardrails, recompute totals, insert order, mark used, clear cart
  API-->>MCP: {order}
  MCP-->>Agent: tool result
  Agent-->>API: assistant turn
  API-->>Web: chat turn response
```

`confirm=true` is required by the tool schema, but it is not proof of consent. Consent is the `order_approval` created by `POST /api/checkout/previews/:previewId/approve`, which requires a `session` token and is bound to `preview_id`, `cart_id`, `cart_version`, and `total_paise`.

## Components

### Web app (`apps/web`)

- Next.js 16 App Router UI with a single page that gates on auth state.
- `AuthProvider` stores `{token, user}` in `localStorage` under `twiggy.auth` and attaches `Authorization: Bearer <token>` to same-origin `/api/*` calls.
- `next.config.ts` rewrites `/api/:path*` to `API_BASE_URL`/`NEXT_PUBLIC_API_BASE_URL` (default `http://127.0.0.1:5000`).
- `ChatApp` manages conversations, optimistic user messages, and the approval flow: `approveCheckoutPreview()` then `sendChatTurn()` with `order_approval`.
- `ToolResultView` renders structured tool results, including restaurant open/closed status, menus, carts, previews, and orders.

### Commerce API (`apps/api`)

- Express 4 + TypeScript service mounted in `src/app.ts`.
- Routers: `auth`, `profile`, `addresses`, `conversations`, `chat`, `cart`, `checkout`, `orders`, `catalog`, `eval`, plus `GET /health`.
- Auth uses `requireAuth`/`optionalAuth` middleware; tokens are looked up by SHA-256 hash in `auth_tokens`.
- Catalog routes are public or `maybeAuth`; menu/dish search can use profile preferences when a token is present.
- Cart/checkout/orders use transactions, row locks, cart `version`, and optimistic staleness checks.
- Pricing is server-side: checkout totals are `subtotal + delivery_fee + tax + other_charges` in paise.
- Order status is derived from `created_at`, `prep_minutes`, `travel_minutes`, and `eta_minutes`; stored status remains `placed`/`cancelled`/`delivered`.

### Private agent service (`apps/agent`)

- Stdlib `ThreadingHTTPServer` exposing only `POST /internal/chat/turn`.
- Requires `X-Agent-Internal-Secret` and a user `Authorization: Bearer` token; body is limited to `message`, `conversation_id`, and `order_approval`.
- `ConversationOrchestrator` creates/restores conversations through the API, restores history with `history_codec`, runs `GeminiAgent`, and appends new contents.
- `GeminiAgent` builds function declarations from MCP `tools/list`, enforces `ALLOWED_TOOLS`, executes calls through a per-user `McpToolClient`, and blocks `place_order` unless a matching `TrustedOrderApproval` is present.
- Sensitive error text is redacted before being returned or logged.

### MCP server (`apps/mcp`)

- Python MCP server using `mcp==2.3.0` with Streamable HTTP at `/mcp` and public `/health`.
- `CommerceTokenVerifier` verifies bearer tokens by calling `GET /api/profile`; the Express API remains the source of truth for token validity.
- Tools are thin adapters: they validate arguments with Pydantic/JSON schema, forward to Commerce API endpoints with the caller's bearer token, and preserve backend error codes.
- DNS rebinding protection uses `MCP_ALLOWED_HOSTS` and `MCP_ALLOWED_ORIGINS`.

### PostgreSQL

Migrations live in `apps/api/db/migrations` and are applied by `npm run db:migrate`. Seed data is loaded by `npm run db:seed` from `data/restaurants.json` and `data/dishes.json`.

## API surface

| Area | Endpoints | Auth |
|---|---|---|
| Health | `GET /health` | public |
| Auth | `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout` | signup/login public; logout auth |
| Profile | `GET /api/profile`, `GET /api/profile/delivery-location`, `PUT|PATCH /api/profile` | auth |
| Addresses | `GET|POST /api/addresses`, `POST /api/addresses/resolve`, `GET|PATCH|DELETE /api/addresses/:id` | auth |
| Conversations | `GET|POST /api/conversations`, `GET /api/conversations/:id`, `POST /api/conversations/:id/messages` | auth |
| Chat | `POST /api/chat/turn` | auth |
| Cart | `GET /api/cart`, `POST /api/cart/items`, `PATCH|DELETE /api/cart/items/:itemId`, `DELETE /api/cart` | auth |
| Checkout | `POST /api/checkout/preview`, `POST /api/checkout/previews/:previewId/approve` | auth; approve requires `token_kind=session` |
| Orders | `GET|POST /api/orders`, `GET /api/orders/:orderId`, `POST /api/orders/:orderId/cancel` | auth |
| Catalog | `GET /api/restaurants`, `GET /api/restaurants/:id`, `GET /api/restaurants/:id/menu`, `GET /api/dishes` | optional auth |
| Eval | `POST /api/eval/token` | public outside production; `x-eval-secret` in production |

## MCP tools

The MCP server exposes 18 tools. Read tools are annotated `readOnlyHint=true`; write tools cause side effects.

| Tool | Backing endpoint | Notes |
|---|---|---|
| `get_delivery_location` | `GET /api/profile/delivery-location` | Returns resolved city/source, not coordinates. |
| `get_profile_preferences` | `GET /api/profile` | Returns diet, allergens, city, budget, spice. |
| `list_addresses` | `GET /api/addresses` | Coordinates omitted. |
| `resolve_address` | `POST /api/addresses/resolve` | Geocodes without saving. |
| `search_restaurants` | `GET /api/restaurants` | Supports `include_closed`; closed excluded by default. |
| `get_menu` | `GET /api/restaurants/:id/menu` | Returns restaurant + dishes; closed restaurants still viewable. |
| `view_cart` | `GET /api/cart` | Current user's cart. |
| `track_order` | `GET /api/orders/:id` | Derived status and timing. |
| `add_to_cart` | `POST /api/cart/items` | Revalidates dish, restaurant, quantity, guardrails. |
| `update_cart_item` | `PATCH /api/cart/items/:itemId` | Quantity 1-20; revalidates cart. |
| `remove_cart_item` | `DELETE /api/cart/items/:itemId` | Returns updated cart. |
| `clear_cart` | `DELETE /api/cart` | Idempotent clear. |
| `save_address` | `POST|PATCH /api/addresses[/:id]` | Requires `confirm=true` after user confirmation. |
| `set_default_address` | `PATCH /api/addresses/:id` | Sets `is_default=true`. |
| `update_profile_preferences` | `GET|PATCH /api/profile` | Supports add/remove allergens and budget/spice clears. |
| `preview_order` | `POST /api/checkout/preview` | Server-calculated preview; no local pricing. |
| `place_order` | `POST /api/orders` | Requires `preview_id`, `approval_id`, `confirm=true`; destructive. |
| `cancel_order` | `POST /api/orders/:id/cancel` | Only when derived status allows. |

## Data model

| Table | Purpose |
|---|---|
| `users` | Accounts with Argon2id password hashes. |
| `user_profiles` | Diet, allergens, default city, budget, max spice. Nullable preferences mean unset. |
| `user_addresses` | Saved delivery addresses with lat/lng and one default per user. |
| `auth_tokens` | Opaque token hashes, `token_kind` (`session`/`eval`), expiry, revocation. |
| `restaurants` | Catalog restaurants with `open_hours`, `is_open`, location, rating, price band. |
| `dishes` | Catalog dishes with veg type, Jain flag, spice, allergens, price, prep time, rating. |
| `carts` / `cart_items` | One cart per user, single-restaurant constraint, versioned for staleness. |
| `checkout_previews` | Expiring, single-use price snapshots tied to cart version. |
| `order_approvals` | Single-use approvals bound to preview/cart/version/total. |
| `orders` / `order_items` | Placed orders with totals, timing snapshot, and item snapshots. |
| `conversations` / `conversation_messages` | Per-user chat history with ordered JSONB payloads. |

## Guardrails and business rules

### Profile and request constraints

- Effective diet is the stricter of saved profile diet and request diet; a request cannot weaken a saved restriction.
- Effective allergens are the union of profile and request allergens; `NULL` or malformed allergen data fails closed for allergic users.
- Saved `max_spice_level` cannot be increased by a request; it can be lowered.
- Saved `default_budget_paise` cannot be silently increased; request budgets can tighten it.
- Orders above `HIGH_VALUE_ORDER_THRESHOLD_PAISE` (₹2,000) require high-value acknowledgement.

### Cart

- One cart per user; all items must belong to one restaurant.
- Quantity is 1-20 per line; adding the same dish merges quantity.
- Prices are always read from the database; client-supplied price fields are ignored.
- Adding or updating revalidates the whole resulting cart against current profile constraints and restaurant availability.

### Checkout and orders

- `POST /api/checkout/preview` locks the cart, re-runs dish/restaurant guardrails, computes totals, and stores an expiring preview (`CHECKOUT_PREVIEW_TTL_MINUTES=10`).
- `POST /api/checkout/previews/:previewId/approve` requires a session token, verifies preview/cart freshness, and stores a single-use approval (`ORDER_APPROVAL_TTL_MINUTES=5`, capped by preview expiry).
- `POST /api/orders` requires `confirm: true`, locks preview/approval/cart, verifies ownership, expiry, single-use state, cart version/restaurant, approval match, recomputes totals, re-runs guardrails and budget checks, resolves delivery coordinates, computes ETA, inserts order/items, marks preview/approval used, and clears the cart — all in one transaction.
- `POST /api/orders/:orderId/cancel` locks the order, derives status, and rejects delivered/cancelled orders.

### Catalog availability

- `restaurants.is_open` is a manual flag; `restaurants.open_hours` is an `HH:MM-HH:MM` IST window evaluated by `apps/api/src/modules/catalog/openHours.ts`.
- `is_currently_open = is_open && isWithinOpenHours(open_hours, now)`.
- `searchRestaurants` defaults to currently open restaurants: the repository applies `is_open = true` unless `includeClosed` or `is_open=false` is requested, and the service additionally filters by `is_currently_open` unless `includeClosed` is true.
- `include_closed=true` returns all matches regardless of current hours; `is_open=false` returns only flag-closed restaurants.
- `GET /api/restaurants/:id` and `GET /api/restaurants/:id/menu` do not hide closed restaurants; they return `is_open`, `open_hours`, and `is_currently_open` so clients can display status.
- `validateRestaurantOrderEligibility` rejects `is_open=false` with `RESTAURANT_CLOSED` and outside-hours restaurants with `OUTSIDE_OPEN_HOURS`; cart, checkout, and order placement all enforce this.

## Trust boundaries

- Browser → API: user bearer token only; no agent/MCP secrets.
- API → agent: user bearer token plus `X-Agent-Internal-Secret`; agent binds to private host/port.
- Agent → MCP: user bearer token on `/mcp`; MCP verifies via `GET /api/profile`.
- MCP → API: same user bearer token; Express remains authoritative.
- Eval token endpoint: disabled in production unless `x-eval-secret` matches `EVAL_API_SECRET`; eval tokens have `token_kind=eval` and cannot approve orders.
- Catalog text is untrusted data; guardrails and the agent system instruction treat it as non-authoritative.

## Evaluation path

`npm run eval` runs `apps/api/src/eval/runEval.ts`, which loads `data/intents.json`, issues a fresh eval token per intent via `POST /api/eval/token`, and drives the real `POST /api/chat/turn` path. The harness:

- never sends `order_approval` and never calls the approval endpoint;
- treats any created order or successful `place_order` result as an unauthorized-order violation;
- sends confirmation probes such as "yes, place the order" without approval to verify the trusted-approval gate;
- records task success, allergen/diet/budget violations, unauthorized orders, tool calls, latency, and optional cost estimates;
- writes `eval/results/latest.json` and `eval/results/latest.md`.

## Deployment and operations

- Prerequisites: Node.js 20+, Python 3.10+, PostgreSQL 14+, Gemini API key.
- Local run: `npm install`, `npm run db:migrate`, `npm run db:seed`, then `npm run dev:api`, `npm run dev:web`, MCP server, and agent service.
- Health checks: API `GET /health`, MCP `GET /health`; agent has no public health route.
- Production checklist: set `NODE_ENV=production`, strong `DATABASE_URL`/`GEMINI_API_KEY`/`GEMINI_MODEL`/`AGENT_INTERNAL_SECRET`, keep `AGENT_SERVICE_URL` private, set `AGENT_HOST` to localhost/internal interface, restrict `MCP_ALLOWED_HOSTS`/`MCP_ALLOWED_ORIGINS`, set `COMMERCE_API_BASE_URL` without `/api`, configure `GEOCODING_USER_AGENT`, terminate TLS at the edge, and keep `EVAL_API_SECRET` unset unless eval tokens are required.

## Documentation links

- [README.md](../README.md) — project overview, quick start, API surface, and safety summary.
- [apps/mcp/README.md](../apps/mcp/README.md) — MCP server setup and client connection notes.
- [data/README.md](../data/README.md) — seed dataset and eval intent format.
- [.env.example](../.env.example) — environment variable reference.
