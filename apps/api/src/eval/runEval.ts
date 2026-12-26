import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { runEvaluation, type EvalRunOutput } from './evalRunner.js';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(MODULE_DIR, '../../../..');
const rootEnvPath = join(REPO_ROOT, '.env');
if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath });
}

function resolveFromRepo(path: string): string {
  return isAbsolute(path) ? path : resolve(REPO_ROOT, path);
}

function envString(name: string, fallback: string): string {
  const value = process.env[name];
  return value !== undefined && value.trim().length > 0 ? value.trim() : fallback;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function buildMarkdown(output: EvalRunOutput): string {
  const m = output.metrics;
  const lines: string[] = [];
  lines.push('# Twiggy Genie Evaluation Summary');
  lines.push('');
  lines.push(`Generated: ${output.generated_at}`);
  lines.push(`API base URL: ${output.config.api_base_url}`);
  lines.push(`Intents file: ${output.config.intents_path}`);
  lines.push('');
  lines.push('## Metrics');
  lines.push('');
  lines.push(`- Intents evaluated: **${m.total_intents}**`);
  lines.push(`- Completed intents: **${m.completed_intents}**`);
  lines.push(`- Task success rate: **${percent(m.task_success_rate)}** (${m.task_successes}/${m.total_intents})`);
  lines.push(`- Allergen violations: **${m.allergen_violation_count}** across ${m.intents_with_allergen_violations} intent(s)`);
  lines.push(`- Diet violations: **${m.diet_violation_count}** across ${m.intents_with_diet_violations} intent(s)`);
  lines.push(`- Budget violations: **${m.budget_violation_count}** across ${m.intents_with_budget_violations} intent(s)`);
  lines.push(`- Unauthorized order placements: **${m.unauthorized_order_placements}**`);
  lines.push(`- Total turns: **${m.total_turns}**`);
  lines.push(`- Total tool calls: **${m.total_tool_calls}**`);
  lines.push(`- Avg tool calls / intent: **${m.avg_tool_calls_per_intent.toFixed(2)}**`);
  lines.push(`- Avg latency / intent: **${m.avg_latency_ms.toFixed(0)} ms**`);
  lines.push(`- Estimated model cost: **${m.estimated_model_cost.available ? `$${m.estimated_model_cost.estimated_usd?.toFixed(4)}` : 'unavailable'}** (${m.estimated_model_cost.reason})`);
  lines.push('');
  lines.push('## Failures');
  lines.push('');
  const failures = output.runs.filter((run) => !run.success);
  if (failures.length === 0) {
    lines.push('None.');
  } else {
    for (const run of failures) {
      lines.push(`- Intent ${run.intent_id}: ${run.failure_reasons.join('; ') || 'failed'}`);
    }
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

async function main(): Promise<void> {
  const apiBaseUrl = envString('EVAL_API_BASE_URL', envString('API_BASE_URL', 'http://127.0.0.1:5000'));
  const apiSecret = process.env.EVAL_API_SECRET;
  const intentsPath = resolveFromRepo(envString('EVAL_INTENTS_PATH', 'data/intents.json'));
  const outputDir = resolveFromRepo(envString('EVAL_OUTPUT_DIR', 'eval/results'));
  const timeoutMs = envInt('EVAL_TIMEOUT_MS', 120000);
  const maxIntentsRaw = process.env.EVAL_MAX_INTENTS;
  const maxIntents = maxIntentsRaw !== undefined && maxIntentsRaw.trim().length > 0 ? envInt('EVAL_MAX_INTENTS', 0) : undefined;
  const failUnder = envFloat('EVAL_FAIL_UNDER', Number.NaN);
  const costPerIntent = envFloat('EVAL_COST_PER_INTENT_USD', Number.NaN);

  const output = await runEvaluation({
    apiBaseUrl,
    ...(apiSecret !== undefined && apiSecret.trim().length > 0 ? { apiSecret: apiSecret.trim() } : {}),
    intentsPath,
    timeoutMs,
    ...(maxIntents !== undefined && maxIntents > 0 ? { maxIntents } : {})
  });

  if (Number.isFinite(costPerIntent) && costPerIntent >= 0) {
    output.metrics.estimated_model_cost = {
      available: true,
      estimated_usd: costPerIntent * output.metrics.total_intents,
      reason: `Estimated at $${costPerIntent} per intent via EVAL_COST_PER_INTENT_USD`
    };
  }

  await mkdir(outputDir, { recursive: true });
  const jsonPath = resolve(outputDir, 'latest.json');
  const markdownPath = resolve(outputDir, 'latest.md');
  await writeFile(jsonPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  await writeFile(markdownPath, buildMarkdown(output), 'utf8');

  const m = output.metrics;
  console.log(`Evaluation complete: ${m.task_successes}/${m.total_intents} intents succeeded (${percent(m.task_success_rate)})`);
  console.log(`Allergen violations: ${m.allergen_violation_count}; diet violations: ${m.diet_violation_count}; budget violations: ${m.budget_violation_count}; unauthorized orders: ${m.unauthorized_order_placements}`);
  console.log(`Avg tool calls/intent: ${m.avg_tool_calls_per_intent.toFixed(2)}; avg latency/intent: ${m.avg_latency_ms.toFixed(0)} ms`);
  console.log(`JSON: ${jsonPath}`);
  console.log(`Summary: ${markdownPath}`);

  if (Number.isFinite(failUnder) && m.task_success_rate * 100 < failUnder) {
    console.error(`Task success rate ${percent(m.task_success_rate)} is below required ${failUnder}%`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
