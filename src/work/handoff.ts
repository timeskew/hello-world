import { randomUUID } from 'node:crypto';
import type { WorkItem } from '../agent/types.js';

/** Parse a free-form handoff into a structured work item. */
export function parseHandoff(raw: string, title?: string): WorkItem {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Work instructions are empty.');
  }

  const firstLine = trimmed.split('\n').find((l) => l.trim().length > 0) ?? 'Untitled work';
  return {
    id: randomUUID(),
    title: title?.trim() || firstLine.slice(0, 80),
    instructions: trimmed,
    createdAt: new Date().toISOString(),
  };
}

export function parseArgs(argv: string[]): {
  title?: string;
  instructions?: string;
  json?: boolean;
  help?: boolean;
} {
  const out: {
    title?: string;
    instructions?: string;
    json?: boolean;
    help?: boolean;
  } = {};
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--title' || arg === '-t') {
      out.title = argv[++i];
    } else if (arg === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    } else {
      rest.push(arg);
    }
  }

  if (rest.length) out.instructions = rest.join(' ');
  return out;
}
