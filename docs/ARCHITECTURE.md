# Twiggy Genie Architecture

Twiggy Genie is a trust-first food-ordering agent. The model can reason and choose tools, but commerce rules, authentication, guardrails, pricing, and order confirmation are enforced by the Express API and MCP layer.

## Components

- **Web app** (`apps/web`): Next.js conversational UI. It calls same-origin `/api/*`, which `next.config.ts` rewrites to the Commerce API.
- **Commerce API** (`apps/api`): Express + TypeScript service for auth, profiles, addresses, catalog, cart, checkout, orders, conversations, chat turns, and the M6 eval harness.
- **Private agent service** (`apps/agent`): Python HTTP service that runs the Gemini function-calling loop, restores/persists conversation history through the API, and calls MCP tools with the user's bearer token.
- **MCP server** (`apps/mcp`): Python MCP Streamable HTTP server exposing 18 commerce tools. It verifies bearer tokens through the Commerce API and forwards tool calls with the caller's token.
- **PostgreSQL**: source of truth for users, profiles, addresses, catalog, carts, checkout previews, orders, conversations, and tokens.

## Request flow

1. The web app sends `POST /api/chat/turn` with the user's bearer token.
2. The API validates the request, loads conversation history, and calls the private agent at `AGENT_SERVICE_URL/internal/chat/turn` with `Authorization: Bearer <user token>` and `X-Agent-Internal-Secret`.
3. The agent verifies the internal secret, creates/restores the conversation through the API, lists MCP tools, and runs Gemini with function declarations only for allowed tools.
4. Gemini may request MCP tool calls. The agent executes them through the MCP client using the user's bearer token; the MCP server validates the token with the API and calls the same authenticated commerce endpoints.
5. The agent returns text, tool-call metadata, and content payloads to the API, which persists messages and returns the turn to the web app.

## Trust boundaries

- The browser never receives `AGENT_INTERNAL_SECRET`, `GEMINI_API_KEY`, database credentials, or MCP internals.
- The agent service is private and should bind to localhost or an internal network interface. It requires both the internal secret and the end-user bearer token.
- The MCP server requires a valid user bearer token for `/mcp`; `/health` is public.
- `place_order` requires a fresh checkout preview and explicit user approval through the trusted approval flow. `confirm=true` alone is not proof of consent.
- Backend guardrails enforce diet, allergen, budget, spice, quantity, restaurant, and order-state rules independently of model output.

## Evaluation path

`npm run eval` runs `data/intents.json` through the real chat → API → agent → MCP → API path. Each intent uses a fresh eval-token user to avoid cart, profile, conversation, or order leakage. The harness never sends `order_approval` and treats any created order or successful `place_order` result as an unauthorized-order violation.
