import { describe, expect, it } from 'vitest';
import { runWork } from '../src/agent/loop.js';
import { createDefaultStore } from '../src/agent/store.js';
import type { ToolContext, WorkItem } from '../src/agent/types.js';
import { fillToolArguments } from '../src/llm/args.js';
import { restaurantTools } from '../src/tools/restaurant.js';

const work: WorkItem = {
  id: 'w',
  title: 'fixture',
  instructions: 'fixture',
};

function tool(name: string) {
  const found = restaurantTools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function context(): ToolContext {
  return { work, store: createDefaultStore() };
}

describe('argument filling', () => {
  it('keeps the full quantity instead of the first digit', async () => {
    const args = await fillToolArguments(tool('receive_inventory'), {
      ...work,
      title: 'Receive delivery',
      instructions: 'Receive 10 lb of TOM-01 into inventory',
    });
    expect(args).toEqual({ sku: 'TOM-01', quantity: 10 });
  });

  it('does not invent a sku or quantity when the request has neither', async () => {
    const args = await fillToolArguments(tool('receive_inventory'), {
      ...work,
      title: 'Receive delivery',
      instructions: 'Receive the delivery that just arrived',
    });
    expect(args.sku).toBeUndefined();
    expect(args.quantity).toBeUndefined();
  });

  it('names purchase-order skus only when the purchase clause names them', async () => {
    const named = await fillToolArguments(tool('create_purchase_order'), {
      ...work,
      instructions: 'Draft a purchase order for TOM-01',
    });
    expect(named.skus).toBe('TOM-01');

    const allLow = await fillToolArguments(tool('create_purchase_order'), {
      ...work,
      instructions:
        'Check inventory for TOM-01. If below reorder, draft a purchase order for low-stock items.',
    });
    expect(allLow.skus).toBeUndefined();
  });

  it('reads a labeled quantity and a lowercase sku', async () => {
    const args = await fillToolArguments(tool('receive_inventory'), {
      ...work,
      instructions: 'Receive sku tom-01 quantity 2.5',
    });
    expect(args).toEqual({ sku: 'TOM-01', quantity: 2.5 });
  });
});

describe('restaurant tools', () => {
  it('checks every item and a single sku', async () => {
    const ctx = context();
    const all = await tool('check_inventory').execute({}, ctx);
    expect(all.ok).toBe(true);
    expect(all.summary).toContain('2 item');
    const one = await tool('check_inventory').execute({ sku: 'OLV-02' }, ctx);
    expect(one.ok).toBe(true);
    expect(one.summary).toContain('above reorder');
    const missing = await tool('check_inventory').execute({ sku: 'ZZZ-99' }, ctx);
    expect(missing).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('receives stock and rejects bad input', async () => {
    const ctx = context();
    const before = ctx.store.inventory.find((item) => item.sku === 'TOM-01')!.quantity;
    const received = await tool('receive_inventory').execute({ sku: 'TOM-01', quantity: 4 }, ctx);
    expect(received.ok).toBe(true);
    expect(ctx.store.inventory.find((item) => item.sku === 'TOM-01')!.quantity).toBe(before + 4);
    expect((await tool('receive_inventory').execute({ sku: 'NOPE', quantity: 1 }, ctx)).ok).toBe(false);
    expect((await tool('receive_inventory').execute({ sku: 'TOM-01', quantity: 0 }, ctx)).ok).toBe(false);
  });

  it('drafts a purchase order for low stock and reports when nothing is needed', async () => {
    const ctx = context();
    const drafted = await tool('create_purchase_order').execute({}, ctx);
    expect(drafted.ok).toBe(true);
    const data = drafted.data as { poId: string; lines: Array<{ sku: string }> };
    expect(data.poId).toMatch(/^PO-/);
    expect(data.lines.map((line) => line.sku).sort()).toEqual(['CHK-03', 'TOM-01']);
    expect(ctx.store.notes[0]).toContain(data.poId);

    for (const item of ctx.store.inventory) item.quantity = item.reorderAt + 5;
    const fine = await tool('create_purchase_order').execute({}, ctx);
    expect(fine.summary).toContain('No purchase order needed');
  });

  it('lists the roster and reassigns a shift', async () => {
    const ctx = context();
    const listed = await tool('list_shifts').execute({}, ctx);
    expect(listed.ok).toBe(true);
    expect(listed.summary).toContain('3 staff');

    const moved = await tool('reassign_shift').execute(
      { fromStaffId: 's1', toStaffId: 's2', shift: 'Fri-eve' },
      ctx,
    );
    expect(moved.ok).toBe(true);
    expect(ctx.store.staff.find((member) => member.id === 's1')!.shifts).not.toContain('Fri-eve');
    expect(ctx.store.staff.find((member) => member.id === 's2')!.shifts).toContain('Fri-eve');
    expect(
      (await tool('reassign_shift').execute(
        { fromStaffId: 's1', toStaffId: 's2', shift: 'Fri-eve' },
        ctx,
      )).error,
    ).toBe('missing_shift');
    expect(
      (await tool('reassign_shift').execute(
        { fromStaffId: 'missing', toStaffId: 's2', shift: 'Tue-eve' },
        ctx,
      )).error,
    ).toBe('not_found');
  });

  it('lists and updates reservations', async () => {
    const ctx = context();
    const booked = await tool('list_reservations').execute({ status: 'booked' }, ctx);
    const rows = (booked.data as { reservations: unknown[] }).reservations;
    expect(rows).toHaveLength(2);

    const updated = await tool('update_reservation').execute(
      { reservationId: 'r100', status: 'cancelled' },
      ctx,
    );
    expect(updated.ok).toBe(true);
    expect(ctx.store.reservations.find((row) => row.id === 'r100')!.status).toBe('cancelled');
    expect(
      (await tool('update_reservation').execute({ reservationId: 'r100', status: 'asleep' }, ctx)).error,
    ).toBe('invalid');
    expect(
      (await tool('update_reservation').execute({ reservationId: 'nope', status: 'seated' }, ctx)).error,
    ).toBe('not_found');
  });

  it('lists and advances orders', async () => {
    const ctx = context();
    const listed = await tool('list_orders').execute({}, ctx);
    expect(listed.summary).toContain('1 order');
    const updated = await tool('update_order_status').execute({ orderId: 'o200', status: 'ready' }, ctx);
    expect(updated.ok).toBe(true);
    expect(ctx.store.orders[0]!.status).toBe('ready');
    expect((await tool('update_order_status').execute({ orderId: 'o200', status: 'burned' }, ctx)).error).toBe(
      'invalid',
    );
    expect((await tool('update_order_status').execute({ orderId: 'missing', status: 'ready' }, ctx)).error).toBe(
      'not_found',
    );
  });

  it('appends an operations note', async () => {
    const ctx = context();
    const result = await tool('add_ops_note').execute({ note: 'Walk-in cleaned after close.' }, ctx);
    expect(result.ok).toBe(true);
    expect(ctx.store.notes).toEqual(['Walk-in cleaned after close.']);
  });
});

describe('lane handoffs', () => {
  it.each([
    ['Show the staff roster and shift list', 'scheduling', 'list_shifts'],
    ['Cancel reservation r100', 'reservations', 'update_reservation'],
    ['List reservations', 'reservations', 'list_reservations'],
    ['Mark order o200 ready', 'orders', 'update_order_status'],
    ['List orders on the expo board', 'orders', 'list_orders'],
    ['Log a note that the walk-in cooler was cleaned after close.', 'ops', 'add_ops_note'],
  ])('%s runs %s/%s', async (instructions, lane, toolName) => {
    const store = createDefaultStore();
    const result = await runWork(
      { title: instructions, instructions },
      { store, useMockEvaluator: true, maxTurns: 4, onApprovalNeeded: async () => 'approve' },
    );
    expect(result.lane).toBe(lane);
    expect(result.status).toBe('completed');
    expect(result.steps.some((step) => step.action === 'tool' && step.toolName === toolName)).toBe(true);
  });
});
