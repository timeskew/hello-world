/**
 * Offline stand-in for Jev when no API credentials are configured.
 * Mirrors Choice / Score / Boolean answer shapes so the agent loop
 * can be exercised without remote calls.
 */
export function createHeuristicEvaluator() {
  return {
    specificationVersion: 'v4' as const,
    provider: 'jev-work-mock',
    modelId: 'heuristic-jev',
    supportedQuestionTypes: ['choice', 'score', 'boolean'] as const,
    async doEvaluate({
      state,
      questions,
    }: {
      state: unknown;
      questions: Record<
        string,
        {
          type: 'choice' | 'score' | 'boolean';
          instructions?: string;
          criteria?: unknown;
        }
      >;
    }) {
      const text = JSON.stringify(state).toLowerCase();
      const answers: Record<string, unknown> = {};

      for (const [id, q] of Object.entries(questions)) {
        if (q.type === 'choice') {
          const criteria = (q.criteria ?? {}) as Record<string, unknown>;
          const keys = Object.keys(criteria);
          const picked = pickChoice(id, keys, text, q.instructions ?? '');
          const probabilities = Object.fromEntries(
            keys.map((k) => [k, k === picked ? 0.82 : Number(((0.18 / Math.max(keys.length - 1, 1))).toFixed(2))]),
          );
          // Renormalize selected option so max is correct after rounding.
          const others = keys.filter((k) => k !== picked);
          const remainder = others.reduce((s, k) => s + (probabilities[k] as number), 0);
          probabilities[picked] = Number((1 - remainder).toFixed(2));
          answers[id] = { type: 'choice', choice: picked, probabilities };
        } else if (q.type === 'score') {
          const levels = Array.isArray(q.criteria) ? q.criteria.length : 3;
          const score = scoreFromText(id, text, levels);
          answers[id] = { type: 'score', score };
        } else {
          answers[id] = {
            type: 'boolean',
            probability: booleanFromText(id, text, q.instructions ?? ''),
          };
        }
      }

      return { answers, warnings: [] };
    },
  };
}

function pickChoice(
  questionId: string,
  keys: string[],
  text: string,
  instructions: string,
): string {
  if (keys.length === 0) return 'unknown';

  if (questionId === 'lane' || /which (team|lane|specialist)/i.test(instructions)) {
    if (/inventory|stock|reorder|par|tomato|flour|oil|chicken|purchase order|\bpo\b/.test(text)) {
      return prefer(keys, 'inventory');
    }
    if (/schedule|shift|staff|roster|cover|call.?out/.test(text)) {
      return prefer(keys, 'scheduling');
    }
    if (/\border\b|kitchen|ticket|expo|menu item|table \d+/.test(text)) {
      return prefer(keys, 'orders');
    }
    if (/reserv|guest|party of|book(ing|ed)?|no.?show/.test(text)) {
      return prefer(keys, 'reservations');
    }
    if (/\?|missing|unclear|which|who|when/.test(text) && text.length < 80) {
      return prefer(keys, 'clarification');
    }
    return prefer(keys, 'ops');
  }

  if (questionId === 'nextAction' || /what should the agent do next/i.test(instructions)) {
    if (/need more|unclear|missing guest|which day/.test(text)) {
      return prefer(keys, 'ask_clarification');
    }
    if (/done|completed|already updated|verified/.test(text)) {
      return prefer(keys, 'complete');
    }
    if (/destructive|delete all|wipe|credentials/.test(text)) {
      return prefer(keys, 'escalate');
    }
    return prefer(keys, 'select_tool');
  }

  if (questionId === 'tool' || /which tool should run/i.test(instructions)) {
    return pickTool(keys, text);
  }

  if (questionId === 'permission' || (keys.includes('clear') && keys.includes('caution'))) {
    if (
      /receive_inventory|create_purchase_order|reassign_shift|update_reservation|update_order_status/.test(
        text,
      ) ||
      /rm |delete|drop |overwrite|send |email|payment|refund|credential/.test(text)
    ) {
      return prefer(keys, 'caution');
    }
    return prefer(keys, 'clear');
  }

  // Keyword match against option keys / criteria text.
  for (const key of keys) {
    if (text.includes(key.replace(/_/g, ' '))) return key;
  }
  return keys[0]!;
}

function pickTool(keys: string[], text: string): string {
  const rules: Array<[RegExp, string]> = [
    [/check inventory|low stock|below par|reorder|inventory count|stock level|on hand/, 'check_inventory'],
    [/receive|add stock|restock|delivery arrived/, 'receive_inventory'],
    [/place.?order|supplier|purchase/, 'create_purchase_order'],
    [/who.?s working|roster|shift list|who covers|list shifts/, 'list_shifts'],
    [/cover|call.?out|reassign shift/, 'reassign_shift'],
    [/list reserv|reservations? for|guest list/, 'list_reservations'],
    [/cancel reserv|no.?show|seat(ed)? the|update reserv/, 'update_reservation'],
    [/open tickets|kitchen|order status|list orders/, 'list_orders'],
    [/mark (ready|served)|bump (ticket|expo)|order o\d+/, 'update_order_status'],
    [/note|log|memo/, 'add_ops_note'],
  ];

  for (const [re, name] of rules) {
    if (re.test(text) && keys.includes(name)) return name;
  }
  return keys[0]!;
}

function scoreFromText(questionId: string, text: string, levels: number): number {
  if (questionId === 'severity') {
    if (/urgent|asap|blocking|out of|86|no show|walk.?out/.test(text)) {
      return Math.min(levels - 1, 3);
    }
    if (/today|tonight|soon|low stock/.test(text)) return Math.min(levels - 1, 2);
    return 1;
  }
  return Math.min(1, levels - 1);
}

function booleanFromText(questionId: string, text: string, instructions: string): number {
  if (questionId === 'needsClarification' || /missing information/i.test(instructions)) {
    if (/tbd|unknown|\?\?\?|someone|somehow/.test(text) && !/sku|guest name|time|quantity/.test(text)) {
      return 0.78;
    }
    return 0.12;
  }
  if (questionId === 'answersQuestion' || /answer the (user|work)/i.test(instructions)) {
    if (/ok|updated|listed|created|reassigned|status|checked|received|drafted|logged|found/.test(text)) {
      return 0.9;
    }
    return 0.35;
  }
  if (questionId === 'safeToReport' || /safe to report/i.test(instructions)) {
    if (/error|failed|unauthorized/.test(text)) return 0.2;
    return 0.92;
  }
  return 0.5;
}

function prefer(keys: string[], wanted: string): string {
  return keys.includes(wanted) ? wanted : keys[0]!;
}
