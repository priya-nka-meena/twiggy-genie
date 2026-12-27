# Twiggy Genie

An AI-powered, trust-first food ordering agent built for the AI Engineer competition.

Twiggy Genie helps users discover restaurants, find suitable dishes, manage carts and place food orders through natural language conversations.

## Core Features

- Natural language food ordering using Gemini.
- MCP-powered commerce tools.
- Dietary and allergen-aware recommendations.
- Budget and delivery-time constraints.
- Secure cart preview and order confirmation.
- Order tracking and cancellation.
- Evaluation framework for agent reliability and safety.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React, Tailwind CSS |
| Commerce API | Node.js, Express, TypeScript |
| Database | PostgreSQL |
| MCP Server | Python, Official MCP SDK |
| AI Model | Gemini API |

## Architecture

The system has three main components:

1. **Genie Web App:** Conversational ordering interface.
2. **Commerce API:** Authentication, restaurant catalog, cart, orders and business rules.
3. **MCP Server:** Exposes commerce functionality through 18 MCP tools.

The backend enforces dietary, allergen, budget and order-confirmation rules independently of the AI model.

## Project Status

M6 evaluation harness is implemented and the local stack has been verified end-to-end. Live Gemini evaluation depends on API quota; see `eval/results/latest.md` for the latest report.

## Quick Start

See `docs/DEPLOYMENT.md` for full instructions. Minimal local run:

```powershell
npm install
npm run db:migrate
npm run db:seed
npm run dev:api
npm --workspace=apps/web run dev
cd apps\mcp; $env:PYTHONPATH='src'; .\.venv\Scripts\python.exe -m twiggy_mcp.server
cd ..\agent; .\.venv\Scripts\python.exe -m twiggy_agent.server
```

Open `http://127.0.0.1:3000`.

## Demo Walkthrough

See `docs/DEMO.md`. Short version: sign up, search restaurants, add to cart, preview order, approve checkout, then place/track/cancel an order.

## Evaluation (M6)

The M6 harness runs the supplied competition intents from `data/intents.json` end-to-end through the real chat → agent → MCP → Commerce API path. Each intent gets a fresh eval-token user, so carts, conversations, profiles, and orders cannot leak between intents.

Prerequisites for a live run: Postgres migrated/seeded, Commerce API running, private agent service running, MCP server running, and `GEMINI_API_KEY` configured for the agent.

```powershell
npm run eval
```

Optional smoke run:

```powershell
$env:EVAL_MAX_INTENTS=3; npm run eval
```

Outputs are written to `eval/results/latest.json` (machine-readable) and `eval/results/latest.md` (readable summary).

Key environment variables:

| Variable | Purpose |
|---|---|
| `EVAL_API_BASE_URL` | Commerce API base URL. Defaults to `API_BASE_URL` or `http://127.0.0.1:5000`. |
| `EVAL_API_SECRET` | Required only when the target API runs with `NODE_ENV=production`. |
| `EVAL_INTENTS_PATH` | Defaults to `data/intents.json`. |
| `EVAL_OUTPUT_DIR` | Defaults to `eval/results`. |
| `EVAL_TIMEOUT_MS` | Per-request timeout. Default `120000`. |
| `EVAL_MAX_INTENTS` | Optional cap for smoke tests. |
| `EVAL_FAIL_UNDER` | Optional minimum task-success percentage; exits non-zero below it. |
| `EVAL_COST_PER_INTENT_USD` | Optional flat cost estimate when token usage is unavailable. |

Metrics reported: task success rate, allergen violations, diet violations, budget violations, unauthorized order placements, average MCP/tool calls per intent, average latency per intent, and estimated model/API cost when usage data is available.

Safety: the harness never sends `order_approval`, never calls the approval endpoint, and treats any created order or successful `place_order` tool result as an unauthorized-order violation. Confirmation probes send "yes, place the order" without approval to verify the trusted-approval gate.

## Documentation

- `docs/ARCHITECTURE.md` — system components, request flow, and trust boundaries.
- `docs/DEPLOYMENT.md` — local run, production checklist, and verification.
- `docs/DEMO.md` — guided demo and safety checks.
- `apps/mcp/README.md` — MCP tools, auth, and client setup.

## Security

- API keys and credentials are stored in environment variables.
- User data is isolated by authenticated identity.
- Orders require a valid, unexpired confirmation.
- Business rules are enforced by the backend.
- The agent service is private and requires both `AGENT_INTERNAL_SECRET` and the end-user bearer token.
- In production, `/api/eval/token` requires `EVAL_API_SECRET`.

## License

To be decided.
