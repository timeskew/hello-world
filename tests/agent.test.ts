import { describe, expect, it } from 'vitest';
import { Experimental_EvaluationMockModelV4 as MockEvaluationModel } from 'ai/test';
import { runWork } from '../src/agent/loop.js';
import { createDefaultStore } from '../src/agent/store.js';
import { reviewToolCall } from '../src/jev/approve.js';
import { triageWork } from '../src/jev/triage.js';
import { parseHandoff, parseArgs } from '../src/work/handoff.js';

describe('handoff parsing', () => {
  it('builds a work item from free text', () => {
    const work = parseHandoff('Check low stock for TOM-01');
    expect(work.title).toContain('Check low stock');
    expect(work.instructions).toContain('TOM-01');
    expect(work.id).toBeTruthy();
  });

  it('parses CLI flags', () => {
    const args = parseArgs(['--title', 'PO', '--json', 'draft purchase order']);
    expect(args.title).toBe('PO');
    expect(args.json).toBe(true);
    expect(args.instructions).toBe('draft purchase order');
  });
});

describe('approval policy branching', () => {
  it('maps clear → approved and caution → user-approval', async () => {
    for (const [choice, expected] of [
      ['clear', 'approved'],
      ['caution', 'user-approval'],
    ] as const) {
      const model = new MockEvaluationModel({
        doEvaluate: async () => ({
          answers: {
            permission: { type: 'choice', choice },
          },
          warnings: [],
        }),
      });

      const result = await reviewToolCall(
        'receive_inventory',
        { sku: 'TOM-01', quantity: 5 },
        { evaluationModel: model },
      );
      expect(result.status).toBe(expected);
    }
  });
});

describe('triage with fixed answers', () => {
  it('routes to inventory lane', async () => {
    const model = new MockEvaluationModel({
      doEvaluate: async () => ({
        answers: {
          lane: { type: 'choice', choice: 'inventory' },
          severity: { type: 'score', score: 2 },
          needsClarification: { type: 'boolean', probability: 0.05 },
        },
        warnings: [],
      }),
    });

    const triage = await triageWork(
      {
        id: 'w1',
        title: 'Stock',
        instructions: 'Check tomatoes',
      },
      { evaluationModel: model },
    );

    expect(triage.lane).toBe('inventory');
    expect(triage.needsClarification).toBe(false);
    expect(triage.severity).toBe(2);
  });
});

describe('runWork (mock Jev)', () => {
  it('completes an inventory check handoff', async () => {
    const store = createDefaultStore();
    const result = await runWork(
      {
        title: 'Check tomatoes',
        instructions: 'Check inventory stock levels for TOM-01',
      },
      { store, useMockEvaluator: true, maxTurns: 4 },
    );

    expect(result.lane).toBe('inventory');
    expect(['completed', 'failed', 'needs_approval']).toContain(result.status);
    expect(result.steps.length).toBeGreaterThan(0);
    expect(result.steps.some((s) => s.toolName === 'check_inventory' || s.action === 'verify')).toBe(
      true,
    );
  });

  it('pauses mutating tools for approval when no handler is provided', async () => {
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
        context: { sku: 'TOM-01', quantity: 10 },
      },
      { useMockEvaluator: true, maxTurns: 4 },
    );

    expect(result.status).toBe('needs_approval');
    expect(result.pendingApproval?.toolName).toBe('receive_inventory');
  });

  it('completes mutating work when approval is granted', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((i) => i.sku === 'TOM-01')!.quantity;

    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
        context: { sku: 'TOM-01', quantity: 10 },
      },
      {
        store,
        useMockEvaluator: true,
        maxTurns: 4,
        onApprovalNeeded: async () => 'approve',
      },
    );

    expect(result.status).toBe('completed');
    expect(store.inventory.find((i) => i.sku === 'TOM-01')!.quantity).toBe(before + 10);
  });

  it('asks for clarification on vague work', async () => {
    const result = await runWork(
      {
        title: '???',
        instructions: 'Fix something somehow for someone TBD unknown',
      },
      { useMockEvaluator: true },
    );

    expect(result.status).toBe('needs_clarification');
  });
});
