import { randomUUID } from 'node:crypto';
import type { ToolDefinition, WorkStore } from '../agent/types.js';

function lowStock(store: WorkStore) {
  return store.inventory.filter((i) => i.quantity <= i.reorderAt);
}

export const restaurantTools: ToolDefinition[] = [
  {
    name: 'check_inventory',
    description: 'List inventory levels and highlight items at or below reorder point.',
    lane: 'inventory',
    requiresApprovalReview: false,
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'Optional SKU filter' },
      },
    },
    async execute(input, ctx) {
      const sku = typeof input.sku === 'string' ? input.sku : undefined;
      const items = sku
        ? ctx.store.inventory.filter((i) => i.sku === sku)
        : ctx.store.inventory;
      if (sku && items.length === 0) {
        return { ok: false, summary: `Unknown SKU ${sku}`, error: 'not_found' };
      }
      const low = items.filter((i) => i.quantity <= i.reorderAt);
      return {
        ok: true,
        summary:
          low.length > 0
            ? `Checked inventory: ${low.length} item(s) at/below reorder.`
            : 'Checked inventory: all filtered items above reorder.',
        data: { items, lowStock: low },
      };
    },
  },
  {
    name: 'receive_inventory',
    description: 'Increase on-hand quantity after a delivery arrives.',
    lane: 'inventory',
    requiresApprovalReview: true,
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: 'SKU to receive' },
        quantity: { type: 'number', description: 'Quantity received' },
      },
      required: ['sku', 'quantity'],
    },
    async execute(input, ctx) {
      const sku = String(input.sku ?? '');
      const quantity = Number(input.quantity ?? 0);
      const item = ctx.store.inventory.find((i) => i.sku === sku);
      if (!item) {
        return { ok: false, summary: `Unknown SKU ${sku}`, error: 'not_found' };
      }
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return { ok: false, summary: 'Quantity must be a positive number', error: 'invalid' };
      }
      item.quantity += quantity;
      return {
        ok: true,
        summary: `Received ${quantity} ${item.unit} of ${item.name} (${sku}). On hand: ${item.quantity}.`,
        data: item,
      };
    },
  },
  {
    name: 'create_purchase_order',
    description: 'Draft a supplier purchase order for low-stock items.',
    lane: 'inventory',
    requiresApprovalReview: true,
    inputSchema: {
      type: 'object',
      properties: {
        skus: { type: 'string', description: 'Comma-separated SKUs, or empty for all low stock' },
      },
    },
    async execute(input, ctx) {
      const raw = typeof input.skus === 'string' ? input.skus.trim() : '';
      const wanted = raw
        ? raw.split(',').map((s) => s.trim()).filter(Boolean)
        : lowStock(ctx.store).map((i) => i.sku);
      const lines = ctx.store.inventory
        .filter((i) => wanted.includes(i.sku))
        .map((i) => ({
          sku: i.sku,
          name: i.name,
          orderQty: Math.max(i.reorderAt * 2 - i.quantity, i.reorderAt),
          unit: i.unit,
        }));
      if (lines.length === 0) {
        return { ok: true, summary: 'No purchase order needed; stock looks fine.', data: { lines } };
      }
      const poId = `PO-${randomUUID().slice(0, 8)}`;
      ctx.store.notes.push(`Created ${poId} with ${lines.length} line(s).`);
      return {
        ok: true,
        summary: `Drafted purchase order ${poId} for ${lines.length} item(s).`,
        data: { poId, lines },
      };
    },
  },
  {
    name: 'list_shifts',
    description: 'Show staff roster and assigned shifts.',
    lane: 'scheduling',
    requiresApprovalReview: false,
    inputSchema: { type: 'object', properties: {} },
    async execute(_input, ctx) {
      return {
        ok: true,
        summary: `Listed ${ctx.store.staff.length} staff member(s).`,
        data: { staff: ctx.store.staff },
      };
    },
  },
  {
    name: 'reassign_shift',
    description: 'Move a shift from one staff member to another to cover a call-out.',
    lane: 'scheduling',
    requiresApprovalReview: true,
    inputSchema: {
      type: 'object',
      properties: {
        fromStaffId: { type: 'string' },
        toStaffId: { type: 'string' },
        shift: { type: 'string' },
      },
      required: ['fromStaffId', 'toStaffId', 'shift'],
    },
    async execute(input, ctx) {
      const from = ctx.store.staff.find((s) => s.id === String(input.fromStaffId));
      const to = ctx.store.staff.find((s) => s.id === String(input.toStaffId));
      const shift = String(input.shift ?? '');
      if (!from || !to) {
        return { ok: false, summary: 'Unknown staff id(s)', error: 'not_found' };
      }
      const idx = from.shifts.indexOf(shift);
      if (idx < 0) {
        return { ok: false, summary: `${from.name} does not have shift ${shift}`, error: 'missing_shift' };
      }
      from.shifts.splice(idx, 1);
      if (!to.shifts.includes(shift)) to.shifts.push(shift);
      return {
        ok: true,
        summary: `Reassigned ${shift} from ${from.name} to ${to.name}.`,
        data: { from, to, shift },
      };
    },
  },
  {
    name: 'list_reservations',
    description: 'List guest reservations and statuses.',
    lane: 'reservations',
    requiresApprovalReview: false,
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', description: 'Optional status filter' },
      },
    },
    async execute(input, ctx) {
      const status = typeof input.status === 'string' ? input.status : undefined;
      const reservations = status
        ? ctx.store.reservations.filter((r) => r.status === status)
        : ctx.store.reservations;
      return {
        ok: true,
        summary: `Found ${reservations.length} reservation(s).`,
        data: { reservations },
      };
    },
  },
  {
    name: 'update_reservation',
    description: 'Update a reservation status (booked, seated, cancelled, no_show).',
    lane: 'reservations',
    requiresApprovalReview: true,
    inputSchema: {
      type: 'object',
      properties: {
        reservationId: { type: 'string' },
        status: { type: 'string' },
      },
      required: ['reservationId', 'status'],
    },
    async execute(input, ctx) {
      const reservation = ctx.store.reservations.find(
        (r) => r.id === String(input.reservationId),
      );
      if (!reservation) {
        return { ok: false, summary: 'Reservation not found', error: 'not_found' };
      }
      const status = String(input.status) as typeof reservation.status;
      const allowed = ['booked', 'seated', 'cancelled', 'no_show'] as const;
      if (!allowed.includes(status)) {
        return { ok: false, summary: `Invalid status ${status}`, error: 'invalid' };
      }
      reservation.status = status;
      return {
        ok: true,
        summary: `Reservation ${reservation.id} marked ${status}.`,
        data: reservation,
      };
    },
  },
  {
    name: 'list_orders',
    description: 'List kitchen / floor orders and their statuses.',
    lane: 'orders',
    requiresApprovalReview: false,
    inputSchema: { type: 'object', properties: {} },
    async execute(_input, ctx) {
      return {
        ok: true,
        summary: `Listed ${ctx.store.orders.length} order(s).`,
        data: { orders: ctx.store.orders },
      };
    },
  },
  {
    name: 'update_order_status',
    description: 'Advance an order status on the expo board.',
    lane: 'orders',
    requiresApprovalReview: true,
    inputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string' },
        status: { type: 'string' },
      },
      required: ['orderId', 'status'],
    },
    async execute(input, ctx) {
      const order = ctx.store.orders.find((o) => o.id === String(input.orderId));
      if (!order) {
        return { ok: false, summary: 'Order not found', error: 'not_found' };
      }
      const status = String(input.status) as typeof order.status;
      const allowed = ['open', 'preparing', 'ready', 'served', 'closed'] as const;
      if (!allowed.includes(status)) {
        return { ok: false, summary: `Invalid status ${status}`, error: 'invalid' };
      }
      order.status = status;
      return {
        ok: true,
        summary: `Order ${order.id} (table ${order.table}) is now ${status}.`,
        data: order,
      };
    },
  },
  {
    name: 'add_ops_note',
    description: 'Append an operations note when no better specialized tool fits.',
    lane: 'ops',
    requiresApprovalReview: false,
    inputSchema: {
      type: 'object',
      properties: {
        note: { type: 'string' },
      },
      required: ['note'],
    },
    async execute(input, ctx) {
      const note = String(input.note ?? ctx.work.instructions);
      ctx.store.notes.push(note);
      return {
        ok: true,
        summary: `Logged ops note (${note.slice(0, 80)}${note.length > 80 ? '…' : ''}).`,
        data: { note },
      };
    },
  },
];

export function toolsForLane(lane: string): ToolDefinition[] {
  return restaurantTools.filter((t) => t.lane === lane || t.lane === 'shared' || t.lane === 'ops');
}
