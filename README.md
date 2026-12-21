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
