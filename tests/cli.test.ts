import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: root,
    encoding: 'utf8',
    input,
    env: {
      ...process.env,
      JEV_WORK_MODE: 'mock',
      AI_GATEWAY_API_KEY: '',
      VERCEL_OIDC_TOKEN: '',
      TYPESAFE_AI_API_KEY: '',
    },
  });
}

describe('cli', () => {
  it('prints help and rejects an empty handoff', () => {
    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('jev-work');

    const empty = runCli([]);
    expect(empty.status).toBe(1);
  });

  it('exits 2 for a json caution pause and keeps quantity 10', () => {
    const result = runCli(['--json', 'Receive 10 lb of TOM-01 into inventory']);
    expect(result.status).toBe(2);
    const body = JSON.parse(result.stdout) as {
      status: string;
      pendingApproval?: { toolName: string; input: { quantity: number } };
    };
    expect(body.status).toBe('needs_approval');
    expect(body.pendingApproval).toMatchObject({
      toolName: 'receive_inventory',
      input: { quantity: 10 },
    });
  });

  it('exits 3 when the work is too vague and 0 when a check completes', () => {
    const vague = runCli(['Fix something somehow for someone TBD unknown']);
    expect(vague.status).toBe(3);
    expect(vague.stdout).toContain('needs_clarification');

    const piped = runCli(['--json'], 'Check inventory for TOM-01\n');
    expect(piped.status).toBe(0);
    const body = JSON.parse(piped.stdout) as { status: string; lane: string };
    expect(body).toMatchObject({ status: 'completed', lane: 'inventory' });
  });
});
