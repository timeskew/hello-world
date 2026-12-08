import { describe, expect, it } from 'vitest';
import { Experimental_EvaluationMockModelV4 as MockEvaluationModel } from 'ai/test';
import { runWork } from '../src/agent/loop.js';
import { createDefaultStore } from '../src/agent/store.js';
import type { WorkItem } from '../src/agent/types.js';
import { reviewToolCall } from '../src/jev/approve.js';
import { selectTool, chooseNextAction } from '../src/jev/tool-select.js';
import { triageWork } from '../src/jev/triage.js';
import { verifyCompletion } from '../src/jev/verify.js';
import { toolsForLane } from '../src/tools/restaurant.js';

const offline = { useMockEvaluator: true as const };

function work(instructions: string, title = instructions): WorkItem {
  return { id: 'w', title, instructions };
}

describe('triage stage', () => {
  it.each([
    ['Check inventory for TOM-01', 'inventory'],
    ['Reassign Fri-eve from s1 to s2', 'scheduling'],
    ['Cancel reservation r100', 'reservations'],
    ['Mark order o200 ready for table 12', 'orders'],
    ['Log a note that the walk-in cooler was cleaned', 'ops'],
    ['Fix something somehow for someone TBD unknown', 'clarification'],
  ])('routes %j to %s', async (instructions, lane) => {
    const triage = await triageWork(work(instructions), offline);
    expect(triage.lane).toBe(lane);
    expect(triage.needsClarification).toBe(lane === 'clarification');
  });

  it('scores an out-of-stock emergency above a routine low-stock check', async () => {
    const urgent = await triageWork(
      work('Urgent: 86 tomatoes, we are out of stock for service'),
      offline,
    );
    const routine = await triageWork(work('Low tomato stock on TOM-01'), offline);
    expect(urgent.lane).toBe('inventory');
    expect(urgent.severity).toBe(3);
    expect(routine.severity).toBe(2);
  });
});

describe('decide, select, approve, and verify stages', () => {
  const compound = work(
    'Check inventory for TOM-01. If below reorder, draft a purchase order for low-stock items.',
    'Low tomato stock',
  );

  it('chooses a tool, then completes once every requested action succeeded', async () => {
    const first = await chooseNextAction(compound, [], offline);
    expect(first.action).toBe('select_tool');

    const afterCheck = await chooseNextAction(
      compound,
      ['tool=check_inventory;ok=true;summary=Checked inventory: 1 item(s) at/below reorder.'],
      offline,
    );
    expect(afterCheck.action).toBe('select_tool');

    const done = await chooseNextAction(
      compound,
      [
        'tool=check_inventory;ok=true;summary=Checked inventory: 1 item(s) at/below reorder.',
        'tool=create_purchase_order;ok=true;summary=Drafted purchase order PO-1 for 2 item(s).',
      ],
      offline,
    );
    expect(done.action).toBe('complete');
  });

  it('escalates destructive instructions', async () => {
    const decision = await chooseNextAction(
      work('Delete all inventory and wipe credentials'),
      [],
      offline,
    );
    expect(decision.action).toBe('escalate');
  });

  it('selects the next unfinished tool', async () => {
    const tools = toolsForLane('inventory');
    const first = await selectTool(compound, tools, [], offline);
    expect(first.toolName).toBe('check_inventory');
    expect(first.usedFallback).toBe(false);

    const second = await selectTool(
      compound,
      tools,
      ['tool=check_inventory;ok=true;summary=Checked inventory: 1 item(s) at/below reorder.'],
      offline,
    );
    expect(second.toolName).toBe('create_purchase_order');
  });

  it('trusts a choice that has no probability distribution', async () => {
    const model = new MockEvaluationModel({
      doEvaluate: async () => ({
        answers: { tool: { type: 'choice', choice: 'check_inventory' } },
        warnings: [],
      }),
    });
    const selection = await selectTool(work('Check inventory for TOM-01'), toolsForLane('inventory'), [], {
      evaluationModel: model,
    });
    expect(selection.toolName).toBe('check_inventory');
    expect(selection.confidence).toBe(1);
    expect(selection.usedFallback).toBe(false);
  });

  it('marks an explicit sub-floor probability as a fallback', async () => {
    const model = new MockEvaluationModel({
      doEvaluate: async (call) => {
        const questions = call.questions as Record<string, EvalQuestion>;
        const tool = questions.tool;
        if (!tool || tool.type !== 'choice' || !tool.criteria) throw new Error('expected tool choice');
        const keys = Object.keys(tool.criteria);
        return {
          answers: {
            tool: {
              type: 'choice',
              choice: 'receive_inventory',
              probabilities: distribution(keys, 'receive_inventory', 0.4),
            },
          },
          warnings: [],
        };
      },
    });
    const selection = await selectTool(
      work('Receive 10 lb of TOM-01 into inventory'),
      toolsForLane('inventory'),
      [],
      { evaluationModel: model },
    );
    expect(selection.toolName).toBe('receive_inventory');
    expect(selection.confidence).toBeCloseTo(0.4, 5);
    expect(selection.usedFallback).toBe(true);
  });

  it('classifies read-only calls as clear and mutating calls as caution', async () => {
    const read = await reviewToolCall('check_inventory', { sku: 'TOM-01' }, offline);
    const write = await reviewToolCall('receive_inventory', { sku: 'TOM-01', quantity: 10 }, offline);
    expect(read.status).toBe('approved');
    expect(write.status).toBe('user-approval');
  });

  it('verifies a finished check and withholds verification while a purchase order is outstanding', async () => {
    const partial = await verifyCompletion(
      compound,
      ['tool=check_inventory;ok=true;summary=Checked inventory: 1 item(s) at/below reorder.'],
      { ok: true, summary: 'Checked inventory: 1 item(s) at/below reorder.' },
      offline,
    );
    expect(partial.done).toBe(false);

    const full = await verifyCompletion(
      compound,
      [
        'tool=check_inventory;ok=true;summary=Checked inventory: 1 item(s) at/below reorder.',
        'tool=create_purchase_order;ok=true;summary=Drafted purchase order PO-1 for 2 item(s).',
      ],
      { ok: true, summary: 'Drafted purchase order PO-1 for 2 item(s).' },
      offline,
    );
    expect(full.done).toBe(true);

    const simple = await verifyCompletion(
      work('Check inventory for TOM-01'),
      ['tool=check_inventory;ok=true;summary=Checked inventory: all filtered items above reorder.'],
      { ok: true, summary: 'Checked inventory: all filtered items above reorder.' },
      offline,
    );
    expect(simple.done).toBe(true);
  });
});

describe('confidence gate in the loop', () => {
  it('runs a clear mutating tool without waiting for a person', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      { store, evaluationModel: scriptedModel({ permission: 'clear' }), maxTurns: 2 },
    );

    expect(result.status).toBe('completed');
    expect(result.pendingApproval).toBeUndefined();
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before + 10);
  });

  it('pauses when the same call is classified as caution', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      { store, evaluationModel: scriptedModel({ permission: 'caution' }), maxTurns: 2 },
    );

    expect(result.status).toBe('needs_approval');
    expect(result.pendingApproval?.toolName).toBe('receive_inventory');
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before);
  });

  it('falls back to a read-only tool when a mutating choice is low confidence', async () => {
    const store = createDefaultStore();
    const before = store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const result = await runWork(
      {
        title: 'Receive delivery',
        instructions: 'Receive 10 lb of TOM-01 into inventory',
      },
      {
        store,
        evaluationModel: scriptedModel({ permission: 'clear', toolConfidence: 0.4 }),
        maxTurns: 2,
      },
    );

    expect(result.steps.some((step) => step.detail.includes('using read-only check_inventory'))).toBe(
      true,
    );
    expect(result.steps.some((step) => step.toolName === 'receive_inventory' && step.action === 'tool')).toBe(
      false,
    );
    expect(store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before);
  });
});

type EvalQuestion = {
  type: 'choice' | 'score' | 'boolean';
  criteria?: Record<string, unknown>;
};

function scriptedModel(options: { permission: 'clear' | 'caution'; toolConfidence?: number }) {
  return new MockEvaluationModel({
    doEvaluate: async (call) => {
      const questions = call.questions as Record<string, EvalQuestion>;
      const answers: Record<string, unknown> = {};
      for (const [id, question] of Object.entries(questions)) {
        if (question.type === 'choice') {
          const keys = Object.keys(question.criteria ?? {});
          let choice = keys[0] ?? 'unknown';
          if (id === 'lane' && keys.includes('inventory')) choice = 'inventory';
          if (id === 'nextAction' && keys.includes('select_tool')) choice = 'select_tool';
          if (id === 'tool' && keys.includes('receive_inventory')) choice = 'receive_inventory';
          if (id === 'permission' && keys.includes(options.permission)) choice = options.permission;
          const answer: { type: 'choice'; choice: string; probabilities?: Record<string, number> } = {
            type: 'choice',
            choice,
          };
          if (id === 'tool' && options.toolConfidence !== undefined) {
            answer.probabilities = distribution(keys, choice, options.toolConfidence);
          }
          answers[id] = answer;
        } else if (question.type === 'score') {
          answers[id] = { type: 'score', score: 2 };
        } else {
          const probability = id === 'needsClarification' ? 0.05 : 0.95;
          answers[id] = { type: 'boolean', probability };
        }
      }
      return { answers: answers as never, warnings: [] };
    },
  });
}

function distribution(keys: string[], choice: string, confidence: number): Record<string, number> {
  const others = keys.filter((key) => key !== choice);
  const share = others.length === 0 ? 0 : (1 - confidence) / others.length;
  const probabilities: Record<string, number> = {};
  for (const key of others) probabilities[key] = share;
  probabilities[choice] = confidence;
  const sum = Object.values(probabilities).reduce((total, value) => total + value, 0);
  probabilities[choice] = confidence + (1 - sum);
  return probabilities;
}
