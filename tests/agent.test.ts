import { describe, expect, it } from 'vitest';
import { Experimental_EvaluationMockModelV4 as MockEvaluationModel } from 'ai/test';
import { runWork } from '../src/agent/loop.js';
import { createDefaultStore } from '../src/agent/store.js';
import { reviewToolCall } from '../src/jev/approve.js';
import { triageWork } from '../src/jev/triage.js';
import { parseArgs, parseHandoff } from '../src/work/handoff.js';

const offline = { useMockEvaluator: true as const };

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

describe('runWork offline loop', () => {
  it('completes an inventory check', async () => {
    const store = createDefaultStore();
    const result = await runWork(
      {
        title: 'Check tomatoes',
        instructions: 'Check inventory stock levels for TOM-01',
      },
      { ...offline, store, maxTurns: 4 },
    );

    expect(result.status).toBe('completed');
    expect(result.lane).toBe('inventory');
    expect(result.steps.some((step) => step.toolName === 'check_inventory' && step.action === 'tool')).toBe(
      true,
    );
    expect(result.steps.some((step) => step.action === 'verify' && step.detail.includes('passed'))).toBe(
      true,
    );
    const checked = result.artifacts.check_inventory as { items: Array<{ sku: string }> };
    expect(checked.items.map((item) => item.sku)).toEqual(['TOM-01']);
  });

  it('pauses a caution tool and keeps the parsed quantity', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      { ...offline, store, maxTurns: 4 },
    );

    expect(result.status).toBe('needs_approval');
    expect(result.pendingApproval).toMatchObject({
      toolName: 'receive_inventory',
      input: { sku: 'TOM-01', quantity: 10 },
    });
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before);
  });

  it('applies a caution tool after approval', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      {
        ...offline,
        store,
        maxTurns: 4,
        onApprovalNeeded: async () => 'approve',
      },
    );

    expect(result.status).toBe('completed');
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before + 10);
  });

  it('does not mutate when a person rejects the caution tool', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      {
        ...offline,
        store,
        maxTurns: 4,
        onApprovalNeeded: async () => 'reject',
      },
    );

    expect(result.status).toBe('failed');
    expect(result.pendingApproval).toBeUndefined();
    expect(result.steps.some((step) => step.approval === 'rejected')).toBe(true);
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before);
  });

  it('drafts a purchase order only after a low-stock check', async () => {
    const paused = await runWork(
      {
        title: 'Low tomato stock',
        instructions:
          'Check inventory for TOM-01. If below reorder, draft a purchase order for low-stock items.',
      },
      { ...offline, maxTurns: 4 },
    );
    expect(paused.status).toBe('needs_approval');
    expect(paused.pendingApproval?.toolName).toBe('create_purchase_order');
    expect(paused.steps.some((step) => step.toolName === 'check_inventory' && step.action === 'tool')).toBe(
      true,
    );

    const store = createDefaultStore();
    const completed = await runWork(
      {
        title: 'Low tomato stock',
        instructions:
          'Check inventory for TOM-01. If below reorder, draft a purchase order for low-stock items.',
      },
      { ...offline, store, maxTurns: 4, onApprovalNeeded: async () => 'approve' },
    );
    expect(completed.status).toBe('completed');
    expect(completed.artifacts.create_purchase_order).toMatchObject({
      lines: [
        expect.objectContaining({ sku: 'TOM-01' }),
        expect.objectContaining({ sku: 'CHK-03' }),
      ],
    });
    expect(store.notes.some((note) => note.startsWith('Created PO-'))).toBe(true);
  });

  it('skips a conditional purchase order when stock is above the reorder point', async () => {
    const store = createDefaultStore();
    const result = await runWork(
      {
        title: 'Flour check',
        instructions:
          'Check inventory for FLR-04. If below reorder, draft a purchase order for that flour.',
      },
      { ...offline, store, maxTurns: 4, onApprovalNeeded: async () => 'approve' },
    );

    expect(result.status).toBe('completed');
    expect(result.steps.filter((step) => step.action === 'tool').map((step) => step.toolName)).toEqual([
      'check_inventory',
    ]);
    expect(store.notes).toEqual([]);
  });

  it('asks for clarification on vague work', async () => {
    const result = await runWork(
      {
        title: '???',
        instructions: 'Fix something somehow for someone TBD unknown',
      },
      offline,
    );

    expect(result.status).toBe('needs_clarification');
    expect(result.lane).toBe('clarification');
  });

  it('escalates destructive work before any tool runs', async () => {
    const store = createDefaultStore();
    const result = await runWork(
      {
        title: 'Wipe',
        instructions: 'Delete all inventory and wipe credentials',
      },
      { ...offline, store, maxTurns: 3 },
    );

    expect(result.status).toBe('escalated');
    expect(result.steps.some((step) => step.action === 'tool')).toBe(false);
    expect(store.inventory).toHaveLength(4);
  });

  it('fails a check for an unknown SKU instead of reporting success', async () => {
    const result = await runWork(
      {
        title: 'Missing sku',
        instructions: 'Check inventory for ZZZ-99',
      },
      { ...offline, maxTurns: 2 },
    );

    expect(result.status).toBe('failed');
    expect(result.steps.some((step) => step.result?.error === 'not_found')).toBe(true);
  });
});
