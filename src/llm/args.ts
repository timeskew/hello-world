import type { ToolDefinition, WorkItem } from '../agent/types.js';

/**
 * Fill tool arguments from the work request and explicit context.
 * Missing mutating fields stay missing so a tool fails closed instead of
 * guessing a SKU, quantity, or staff id.
 */
export async function fillToolArguments(
  tool: ToolDefinition,
  work: WorkItem,
): Promise<Record<string, unknown>> {
  const text = `${work.title}\n${work.instructions}`;
  const ctx = work.context ?? {};
  const args: Record<string, unknown> = { ...pickContextFields(tool, ctx) };

  switch (tool.name) {
    case 'check_inventory': {
      const sku = firstSku(text);
      if (args.sku === undefined && sku) args.sku = sku;
      break;
    }
    case 'receive_inventory': {
      const sku = firstSku(text);
      const quantity = quantityFrom(text);
      if (args.sku === undefined && sku) args.sku = sku;
      if (args.quantity === undefined && quantity !== undefined) args.quantity = quantity;
      break;
    }
    case 'create_purchase_order': {
      // A SKU earlier in the request (the item to check) should not narrow a
      // purchase order that asks for every low-stock item.
      const purchaseClause = text.match(/(?:purchase order|\bpo\b)[^\n.]{0,80}/i)?.[0] ?? '';
      const skus = [...purchaseClause.matchAll(/\b([A-Za-z]{3}-\d{2})\b/g)].map((match) =>
        match[1]!.toUpperCase(),
      );
      if (args.skus === undefined && skus.length > 0) args.skus = [...new Set(skus)].join(',');
      break;
    }
    case 'reassign_shift': {
      assignIfMissing(args, 'fromStaffId', match(text, /\bfrom\s+(s\d)\b/i)?.toLowerCase());
      assignIfMissing(args, 'toStaffId', match(text, /\bto\s+(s\d)\b/i)?.toLowerCase());
      assignIfMissing(args, 'shift', match(text, /\b((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)-(?:day|eve))\b/i));
      break;
    }
    case 'list_reservations': {
      if (args.status === undefined) {
        if (/\bno[-\s]?show/i.test(text)) args.status = 'no_show';
        else if (/\bcancel/i.test(text)) args.status = 'cancelled';
        else if (/\bseated\b/i.test(text)) args.status = 'seated';
        else if (/\bbooked\b/i.test(text)) args.status = 'booked';
      }
      break;
    }
    case 'update_reservation': {
      assignIfMissing(args, 'reservationId', match(text, /\b(r\d+)\b/i)?.toLowerCase());
      if (args.status === undefined) {
        if (/\bcancel/i.test(text)) args.status = 'cancelled';
        else if (/\bno[-\s]?show/i.test(text)) args.status = 'no_show';
        else if (/\bseat/i.test(text)) args.status = 'seated';
      }
      break;
    }
    case 'update_order_status': {
      assignIfMissing(args, 'orderId', match(text, /\b(o\d+)\b/i)?.toLowerCase());
      if (args.status === undefined) {
        if (/\bready\b/i.test(text)) args.status = 'ready';
        else if (/\bserved\b/i.test(text)) args.status = 'served';
        else if (/\bclosed\b/i.test(text)) args.status = 'closed';
        else if (/\bpreparing\b/i.test(text)) args.status = 'preparing';
        else if (/\bopen\b/i.test(text)) args.status = 'open';
      }
      break;
    }
    case 'add_ops_note': {
      if (args.note === undefined) args.note = work.instructions;
      break;
    }
    default:
      break;
  }

  return args;
}

function pickContextFields(
  tool: ToolDefinition,
  ctx: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(tool.inputSchema.properties)) {
    if (ctx[key] !== undefined) out[key] = ctx[key];
  }
  return out;
}

function assignIfMissing(args: Record<string, unknown>, key: string, value: string | undefined): void {
  if (args[key] === undefined && value !== undefined) args[key] = value;
}

function firstSku(text: string): string | undefined {
  return text.match(/\b([A-Za-z]{3}-\d{2})\b/)?.[1]?.toUpperCase();
}

function quantityFrom(text: string): number | undefined {
  const withUnit = text.match(/(\d+(?:\.\d+)?)\s*(?:lb|kg|l|units?)\b/i)?.[1];
  const labeled = text.match(/\bquantity\s*[:=]?\s*(\d+(?:\.\d+)?)\b/i)?.[1];
  const raw = withUnit ?? labeled;
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function match(text: string, pattern: RegExp): string | undefined {
  return text.match(pattern)?.[1];
}
