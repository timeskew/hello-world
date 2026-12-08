#!/usr/bin/env node
import { runWork } from './agent/loop.js';
import { formatSteps, summarizeResult } from './llm/summarize.js';
import { parseArgs, parseHandoff } from './work/handoff.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function printHelp(): void {
  console.log(`jev-work — hand work to a Jev-gated restaurant ops agent

Usage:
  jev-work "Check low stock and draft a PO if needed"
  jev-work --title "Call-out" "Reassign Fri-eve from s1 to s2"
  echo "Mark order o200 ready" | jev-work --json

Flags:
  -t, --title    Short work title
  --json         Print full AgentResult JSON
  -h, --help     Show help

Credentials (optional — mock Jev is used when absent):
  AI_GATEWAY_API_KEY / VERCEL_OIDC_TOKEN  → model typesafe-ai/jev
  TYPESAFE_AI_API_KEY                    → typeSafeAi jev-latest
  JEV_WORK_MODE=mock|live                → force evaluator mode
`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const stdin = await readStdin();
  const instructions = args.instructions ?? stdin;
  if (!instructions.trim()) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const work = parseHandoff(instructions, args.title);
  const result = await runWork(work);

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(summarizeResult(result));
    console.log('\nSteps:');
    console.log(formatSteps(result.steps));
    if (Object.keys(result.artifacts).length) {
      console.log('\nArtifacts:');
      console.log(JSON.stringify(result.artifacts, null, 2));
    }
  }

  process.exitCode = exitCodeFor(result.status);
}

function exitCodeFor(status: string): number {
  if (status === 'failed' || status === 'needs_approval') return 2;
  if (status === 'needs_clarification' || status === 'escalated') return 3;
  return 0;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
