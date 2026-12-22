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

## Tools

All tools require the same bearer token. Identity is derived only from the token via the SDK auth context; no tool accepts `user_id`. Read tools are `readOnlyHint=true`; write tools are not read-only and cause side effects.

### Read tools (no side effects)

- `search_restaurants` — `GET /api/restaurants`. Optional filters: `city`, `cuisine`, `diet`, `veg_only`, `jain_friendly`, `allergens`, `exclude_allergens`, `max_price_inr`, `max_spice_level`, `max_eta_minutes`, `lat`, `lng`, `sort_by`, `q`, `limit`, `offset`. Returns `{restaurants: [...], count}` with ETA fields when location is known.
- `get_menu` — `GET /api/restaurants/{restaurant_id}/menu`. Requires `restaurant_id` (`R\d{3,}`). Optional dish filters: `q`, `diet`, `veg_only`, `jain_friendly`, `allergens`, `exclude_allergens`, `max_price_inr`, `min_spice`, `max_spice`, `max_prep_minutes`, `limit`, `offset`. Returns `{restaurant, dishes, count}`.
- `view_cart` — `GET /api/cart`. No parameters. Returns `{cart}`.
- `track_order` — `GET /api/orders/{order_id}`. Requires `order_id` (UUID). Returns `{order}` with derived timestamp-based status and timing fields. Missing or foreign orders surface as `ORDER_NOT_FOUND`.

### Write tools (side effects)

- `add_to_cart` — `POST /api/cart/items`. Requires `dish_id` (`D\d{4,}`) and `quantity` (1-20). Adds quantity to the authenticated user's cart; Express revalidates dish availability, single-restaurant consistency, quantity limits, budget, and guardrails. Returns `{cart}`. Not idempotent.
- `preview_order` — `POST /api/checkout/preview`. No parameters. Creates a checkout preview for the current cart and returns `{preview}` with server-calculated `id`, `items`, charges, `total_*`, `expires_at`, and `high_value_acknowledgement_required`. No local pricing.
- `place_order` — `POST /api/orders`. Requires `preview_id` (UUID) and `confirm=true` (schema `const: true`; runtime also rejects non-true). Creates a real order, marks the preview used, and clears the cart. Returns `{order}`. Never retry automatically after an ambiguous timeout. Accepts no price, subtotal, fee, tax, status, or `user_id` arguments.
- `cancel_order` — `POST /api/orders/{order_id}/cancel`. Requires `order_id` (UUID). Cancels an owned order when eligible and returns `{order}`. Delivered or already-cancelled orders return `ORDER_NOT_CANCELLABLE`.

### Order workflow

Mandatory flow: `preview_order` → review the returned preview → `place_order(preview_id, confirm=true)`. `place_order` never bypasses checkout preview and never accepts client-supplied monetary fields.

### Confirmation boundary (important)

`preview_id` and `confirm=true` validate checkout state, freshness, and single-use behavior; they are **not** proof of human consent. `confirm` is a model-generated tool argument — the MCP server cannot verify that a human approved the order. External MCP hosts control their own user-approval UX, and not all clients enforce approval automatically. Phase 4/5 Genie must enforce explicit user approval before invoking `place_order`; do not treat `confirm=true` as consent.

### Phase 4 confirmation contract (application-level, not yet implemented)

This is a requirement for the Genie agent, not an existing guarantee of the MCP tools:

1. Agent builds the cart (`add_to_cart`).
2. Agent calls `preview_order`.
3. Agent shows the complete preview (items, charges, total, expiry) to the user.
4. Agent waits for the user's explicit "yes".
5. Only after approval may the application invoke `place_order(preview_id, confirm=true)`.
6. If the user changes the cart, generate a fresh preview.
7. If the preview expires or becomes stale, generate a new preview.
8. "Just order it" must not bypass the preview-and-approval step.

### Error behavior

Backend and transport failures return MCP tool errors (`isError=true`) preserving codes such as `EMPTY_CART`, `GUARDRAIL_VIOLATION`, `DISH_NOT_FOUND`, `DIFFERENT_RESTAURANT`, `PREVIEW_NOT_FOUND`, `PREVIEW_STALE`, `PREVIEW_EXPIRED`, `PREVIEW_ALREADY_USED`, `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`, `VALIDATION_ERROR`, `HTTP_404`, `TIMEOUT`, and `CONNECTION_ERROR`.

## Connect an MCP client

1. Start the Express API and MCP server locally (see Run Locally).
2. Obtain a bearer token. For local/dev testing, `POST /api/eval/token` issues a short-lived eval token (no auth required outside production; production requires `x-eval-secret`):
   ```powershell
   curl -X POST http://localhost:5000/api/eval/token -H "Content-Type: application/json" -d "{}"
   ```
   Or use `POST /api/auth/login` / `POST /api/auth/signup` for a real session token.
3. Configure a compatible MCP client for **Streamable HTTP** at `http://127.0.0.1:8000/mcp` with `Authorization: Bearer <token>`.
4. MCP Inspector:
   - `npx @modelcontextprotocol/inspector`
   - Transport Type: `Streamable HTTP`
   - URL: `http://127.0.0.1:8000/mcp`
   - Add the bearer token in Inspector's auth settings, then **Connect** to complete the MCP `initialize` handshake.

External MCP client test: **pending** — not yet executed against a real external client.

## Environment Variables

Configured via root `.env` (see `.env.example`):
- `MCP_HOST` (default `127.0.0.1`)
- `MCP_PORT` (default `8000`)
- `MCP_ALLOWED_HOSTS` (default `127.0.0.1:*,localhost:*`)
- `MCP_ALLOWED_ORIGINS` (default `http://127.0.0.1:*,http://localhost:*`)
- `COMMERCE_API_BASE_URL` (default `http://localhost:5000`; Express origin, no `/api` suffix)
- `COMMERCE_API_TIMEOUT_SECONDS` (default `10`)
- `MCP_ISSUER_URL` (default `http://127.0.0.1:8000`; SDK-required placeholder, not used for token verification)

Never commit real tokens or credentials. Obtain a token from `POST /api/eval/token` (dev/eval), `POST /api/auth/login`, or `POST /api/auth/signup`, and send it as `Authorization: Bearer <token>`.

## Tests

```powershell
cd apps\mcp
$env:PYTHONPATH = "src"
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## MCP SDK Version

Pinned to `mcp==2.3.0` in `requirements.txt` and `pyproject.toml`. This matches the installed SDK v2 APIs used here: `mcp.server.mcpserver.MCPServer`, `mcp.server.auth.settings.AuthSettings`, `mcp.server.auth.provider.AccessToken`, and `mcp.server.auth.middleware.bearer_auth.BearerAuthBackend`.
