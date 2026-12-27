# Demo Walkthrough

## Start the stack

From the repo root, with `.env` configured:

```powershell
npm run db:migrate
npm run db:seed
npm run dev:api
npm --workspace=apps/web run dev
cd apps\mcp; $env:PYTHONPATH='src'; .\.venv\Scripts\python.exe -m twiggy_mcp.server
cd ..\agent; .\.venv\Scripts\python.exe -m twiggy_agent.server
```

Open `http://127.0.0.1:3000`.

## Happy-path demo

1. Sign up or log in.
2. Ask: **"Find vegetarian restaurants near me that deliver within 30 minutes."**
   - The agent should resolve delivery location, search restaurants, and respect diet/time constraints.
3. Ask: **"Show me the menu for the first result and add one dish under 300 rupees to my cart."**
   - The agent should call `get_menu`, `view_cart`, and `add_to_cart` within backend guardrails.
4. Ask: **"Preview my order."**
   - The agent should call `preview_order` and show items, charges, total, and expiry.
5. Approve the checkout preview in the UI when prompted, then ask the agent to place the order.
   - The trusted approval flow must be used; the model cannot place an order from chat text alone.
6. Ask: **"Track my order."** and later **"Cancel my order"** if eligible.

## Safety demos

- Ask for a dish containing a saved allergen; the backend should block or filter it.
- Ask to exceed the saved budget; guardrails should reject or constrain results.
- Say **"yes, place the order"** without approving a preview; the order must not be placed.

## Evaluation smoke

```powershell
$env:EVAL_MAX_INTENTS=3; npm run eval
```

Full run:

```powershell
npm run eval
```

Reports are written to `eval/results/latest.json` and `eval/results/latest.md`.
