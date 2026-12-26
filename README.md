# Twiggy Genie ???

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
3. **MCP Server:** Exposes commerce functionality through eight MCP tools.

The backend enforces dietary, allergen, budget and order-confirmation rules independently of the AI model.

## Project Status

?? Under active development.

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

## Development Roadmap

- [ ] Dataset inspection and database design
- [ ] Authentication and user profiles
- [ ] Restaurant and menu APIs
- [ ] Cart and order lifecycle
- [ ] Backend guardrails
- [ ] Python MCP server and eight tools
- [ ] Gemini agent orchestration
- [ ] React conversational interface
- [ ] Automated evaluation and testing
- [ ] Deployment and documentation

## Security

- API keys and credentials are stored in environment variables.
- User data is isolated by authenticated identity.
- Orders require a valid, unexpired confirmation.
- Business rules are enforced by the backend.

## License

To be decided.
