# Twiggy Genie MCP Server

Python MCP server using the official `mcp` SDK and **Streamable HTTP** transport. It exposes commerce tools to the agent while remaining a thin adapter: Express owns authentication, guardrails, pricing, and order state.

## Local setup

```powershell
cd apps\mcp
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

## Run locally

```powershell
$env:PYTHONPATH = "src"
.\.venv\Scripts\python.exe -m twiggy_mcp.server
```

Endpoints:

- Health check: `GET http://127.0.0.1:8000/health` (public)
- Streamable HTTP MCP endpoint: `http://127.0.0.1:8000/mcp` (requires bearer auth)

## Authentication

The MCP endpoint requires a Twiggy Genie bearer token. The server verifies tokens by calling `GET {COMMERCE_API_BASE_URL}/api/profile` with the caller's `Authorization: Bearer <token>` unchanged. A `200` response maps to an MCP `AccessToken` whose `subject` is the Express `user.id`; `401`/`403` reject the token. Missing, malformed, invalid, expired, and revoked tokens are rejected before tools run. `/health` remains public.

No tool accepts `user_id`; identity comes only from the token.

## Tools

Read tools are annotated `readOnlyHint=true`; write tools cause side effects.

### Read tools

| Tool | Backing endpoint | Notes |
|---|---|---|
| `get_delivery_location` | `GET /api/profile/delivery-location` | Resolved city/source; no coordinates. |
| `get_profile_preferences` | `GET /api/profile` | Diet, allergens, city, budget, spice. |
| `list_addresses` | `GET /api/addresses` | Coordinates omitted. |
| `resolve_address` | `POST /api/addresses/resolve` | Geocodes without saving. |
| `search_restaurants` | `GET /api/restaurants` | Supports `include_closed`; closed excluded by default. |
| `get_menu` | `GET /api/restaurants/:id/menu` | Restaurant + dishes; closed restaurants remain viewable. |
| `view_cart` | `GET /api/cart` | Current user's cart. |
| `track_order` | `GET /api/orders/:id` | Derived status and timing. |

### Write tools

| Tool | Backing endpoint | Notes |
|---|---|---|
| `add_to_cart` | `POST /api/cart/items` | `dish_id` + `quantity` 1-20; Express revalidates guardrails. |
| `update_cart_item` | `PATCH /api/cart/items/:itemId` | Quantity 1-20; revalidates cart. |
| `remove_cart_item` | `DELETE /api/cart/items/:itemId` | Returns updated cart. |
| `clear_cart` | `DELETE /api/cart` | Idempotent clear. |
| `save_address` | `POST|PATCH /api/addresses[/:id]` | Requires `confirm=true` after user confirmation. |
| `set_default_address` | `PATCH /api/addresses/:id` | Sets `is_default=true`. |
| `update_profile_preferences` | `GET|PATCH /api/profile` | Diet, allergens add/remove, budget, spice. |
| `preview_order` | `POST /api/checkout/preview` | Server-calculated preview; no local pricing. |
| `place_order` | `POST /api/orders` | Requires `preview_id`, `approval_id`, `confirm=true`; add `high_value_acknowledged=true` for orders above ₹2,000; destructive. |
| `cancel_order` | `POST /api/orders/:id/cancel` | Only when derived status allows. |

## Order workflow and approval boundary

Mandatory flow for the Genie agent:

1. Build the cart with `add_to_cart`.
2. Call `preview_order` and show the complete preview (items, charges, total, expiry) to the user.
3. The user approves the checkout preview in the Genie UI, which calls `POST /api/checkout/previews/:previewId/approve` and returns a single-use `approval_id`.
4. Only then may the agent call `place_order(preview_id, approval_id, confirm=true)`, adding `high_value_acknowledged=true` when the preview total is above ₹2,000.
5. If the cart changes or the preview expires, generate a fresh preview and approval.

`confirm=true` is required by the schema, but it is **not** proof of human consent. `place_order` also requires `approval_id` from the trusted approval endpoint; Express enforces preview freshness, cart version, totals, guardrails, high-value acknowledgement, and single-use approval inside a transaction. External MCP clients must implement their own approval UX and obtain `approval_id` from the same endpoint.

## Error behavior

Backend and transport failures return MCP tool errors (`isError=true`) preserving codes such as `EMPTY_CART`, `GUARDRAIL_VIOLATION`, `DISH_NOT_FOUND`, `DIFFERENT_RESTAURANT`, `PREVIEW_NOT_FOUND`, `PREVIEW_STALE`, `PREVIEW_EXPIRED`, `PREVIEW_ALREADY_USED`, `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`, `VALIDATION_ERROR`, `HTTP_404`, `TIMEOUT`, and `CONNECTION_ERROR`.

## Connect an MCP client

1. Start the Express API and MCP server locally.
2. Obtain a bearer token:
   - Dev/eval: `POST /api/eval/token` (production requires `x-eval-secret`).
   - Real user: `POST /api/auth/login` or `POST /api/auth/signup`.
3. Configure a compatible MCP client for **Streamable HTTP** at `http://127.0.0.1:8000/mcp` with `Authorization: Bearer <token>`.
4. MCP Inspector:
   - `npx @modelcontextprotocol/inspector`
   - Transport Type: `Streamable HTTP`
   - URL: `http://127.0.0.1:8000/mcp`
   - Add the bearer token in Inspector's auth settings, then **Connect** to complete the MCP `initialize` handshake.

Never commit real tokens or credentials.

## Environment variables

Configured via root `.env` (see `.env.example`):

- `MCP_HOST` (default `127.0.0.1`)
- `MCP_PORT` (default `8000`)
- `MCP_ALLOWED_HOSTS` (default `127.0.0.1:*,localhost:*`)
- `MCP_ALLOWED_ORIGINS` (default `http://127.0.0.1:*,http://localhost:*`)
- `COMMERCE_API_BASE_URL` (default `http://localhost:5000`; Express origin, no `/api` suffix)
- `COMMERCE_API_TIMEOUT_SECONDS` (default `10`)
- `MCP_ISSUER_URL` (default `http://127.0.0.1:8000`; SDK-required placeholder, not used for token verification)

## Tests

```powershell
cd apps\mcp
$env:PYTHONPATH = "src"
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```

## MCP SDK version

Pinned to `mcp==2.3.0` in `requirements.txt` and `pyproject.toml`.
