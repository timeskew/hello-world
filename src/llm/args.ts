import type { ToolDefinition, WorkItem } from '../agent/types.js';

/**
 * Fill tool arguments. Uses lightweight heuristics so the loop works
 * offline; when OPENAI_API_KEY is set, a generative model can be wired in
 * later without changing the agent contract (Jev picks tools; LLM fills args).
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
      const sku = match(text, /\b([A-Z]{3}-\d{2})\b/) ?? (ctx.sku as string | undefined);
      if (sku) args.sku = sku;
      break;
    }
    case 'receive_inventory': {
      args.sku =
        args.sku ??
        match(text, /\b([A-Z]{3}-\d{2})\b/) ??
        'TOM-01';
      args.quantity =
        args.quantity ??
        Number(match(text, /(\d+(?:\.\d+)?)\s*(?:lb|kg|L|units?)/i)?.[0] ?? 10);
      break;
    }
    case 'create_purchase_order': {
      const skus = [...text.matchAll(/\b([A-Z]{3}-\d{2})\b/g)].map((m) => m[1]);
      if (skus.length) args.skus = skus.join(',');
      break;
    }
    case 'reassign_shift': {
      args.fromStaffId = args.fromStaffId ?? match(text, /from\s+(s\d)/i) ?? 's1';
      args.toStaffId = args.toStaffId ?? match(text, /to\s+(s\d)/i) ?? 's2';
      args.shift =
        args.shift ??
        match(text, /\b((?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)-(?:day|eve))\b/i) ??
        'Fri-eve';
      break;
    }
    case 'update_reservation': {
      args.reservationId =
        args.reservationId ?? match(text, /\b(r\d+)\b/i) ?? 'r100';
      args.status =
        args.status ??
        (/\bcancel/i.test(text)
          ? 'cancelled'
          : /\bno[-\s]?show/i.test(text)
            ? 'no_show'
            : /\bseat/i.test(text)
              ? 'seated'
              : 'booked');
      break;
    }
    case 'update_order_status': {
      args.orderId = args.orderId ?? match(text, /\b(o\d+)\b/i) ?? 'o200';
      args.status =
        args.status ??
        (/\bready\b/i.test(text)
          ? 'ready'
          : /\bserved\b/i.test(text)
            ? 'served'
            : /\bclosed\b/i.test(text)
              ? 'closed'
              : 'preparing');
      break;
    }
    case 'add_ops_note': {
      args.note = args.note ?? work.instructions;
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

function match(text: string, re: RegExp): string | undefined {
  const m = text.match(re);
  return m?.[1] ?? m?.[0];
}
