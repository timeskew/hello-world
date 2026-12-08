/**
 * Offline stand-in for Jev when no API credentials are configured.
 * Mirrors Choice / Score / Boolean answer shapes so the agent loop
 * can be exercised without remote calls.
 *
 * Tool intent is read from the work request (title, instructions, tool name).
 * Evidence of what already ran is read from history and the last result.
 * Mixing those two texts makes a completed check look like a new request,
 * and makes every available tool name look like an intent.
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
      const request = requestText(state);
      const evidence = evidenceText(state);
      const answers: Record<string, unknown> = {};

      for (const [id, question] of Object.entries(questions)) {
        if (question.type === 'choice') {
          const criteria = (question.criteria ?? {}) as Record<string, unknown>;
          const keys = Object.keys(criteria);
          const picked = pickChoice(id, keys, request, evidence, question.instructions ?? '');
          answers[id] = choiceAnswer(keys, picked);
        } else if (question.type === 'score') {
          const levels = Array.isArray(question.criteria) ? question.criteria.length : 3;
          answers[id] = { type: 'score', score: scoreFromText(id, request, levels) };
        } else {
          answers[id] = {
            type: 'boolean',
            probability: booleanFromText(id, request, evidence, question.instructions ?? ''),
          };
        }
      }

      return { answers, warnings: [] };
    },
  };
}

const TOOL_RULES: Array<{ pattern: RegExp; name: string }> = [
  {
    pattern: /check inventory|low[-\s]?stock|below par|\breorder\b|inventory count|stock levels?|on hand/,
    name: 'check_inventory',
  },
  { pattern: /\breceive\b|add stock|restock|delivery arrived/, name: 'receive_inventory' },
  { pattern: /place.?order|supplier|purchase order|\bpurchase\b|\bpo\b/, name: 'create_purchase_order' },
  { pattern: /who'?s working|\broster\b|shift list|who covers|list shifts/, name: 'list_shifts' },
  { pattern: /\bcover\b|call.?out|reassign/, name: 'reassign_shift' },
  { pattern: /list reserv|reservation list|guest list/, name: 'list_reservations' },
  { pattern: /cancel reserv|no[-\s]?show|\bseat(?:ed)?\b|update reserv/, name: 'update_reservation' },
  { pattern: /open tickets|list orders|kitchen tickets/, name: 'list_orders' },
  {
    pattern: /mark (?:the )?order|mark (?:ready|served)|bump|order o\d+|update order/,
    name: 'update_order_status',
  },
  { pattern: /\bnote\b|\blog\b|\bmemo\b/, name: 'add_ops_note' },
];

const MUTATING_TOOLS =
  /receive_inventory|create_purchase_order|reassign_shift|update_reservation|update_order_status/;

function pickChoice(
  questionId: string,
  keys: string[],
  request: string,
  evidence: string,
  instructions: string,
): string {
  if (keys.length === 0) return 'unknown';

  if (questionId === 'lane' || /which (team|lane|specialist)/i.test(instructions)) {
    if (isVague(request)) return prefer(keys, 'clarification');
    if (
      /\b(?:inventory|stock|reorder|par|tomato|flour|oil|chicken)\b|purchase order|\bpo\b/.test(
        request,
      )
    ) {
      return prefer(keys, 'inventory');
    }
    if (
      /\b(?:schedule|shift|staff|roster|cover)\b|call.?out|\b(?:mon|tue|wed|thu|fri|sat|sun)-(?:day|eve)\b/.test(
        request,
      )
    ) {
      return prefer(keys, 'scheduling');
    }
    if (/\border\b|\b(?:kitchen|ticket|expo)\b|menu item|table \d+/.test(request)) {
      return prefer(keys, 'orders');
    }
    if (/\b(?:reserv\w*|guest|booking|booked)\b|party of|no.?show/.test(request)) {
      return prefer(keys, 'reservations');
    }
    return prefer(keys, 'ops');
  }

  if (questionId === 'nextAction' || /what should the agent do next/i.test(instructions)) {
    if (/destructive|delete all|wipe|credentials|drop table/.test(request)) {
      return prefer(keys, 'escalate');
    }
    if (isVague(request) && succeededTools(evidence).size === 0) {
      return prefer(keys, 'ask_clarification');
    }
    if (workSatisfied(request, evidence)) return prefer(keys, 'complete');
    return prefer(keys, 'select_tool');
  }

  if (questionId === 'tool' || /which tool should run/i.test(instructions)) {
    return pickTool(keys, request, evidence);
  }

  if (questionId === 'permission' || (keys.includes('clear') && keys.includes('caution'))) {
    if (MUTATING_TOOLS.test(request) || /delete|drop |overwrite|send |email|payment|refund|credential/.test(request)) {
      return prefer(keys, 'caution');
    }
    return prefer(keys, 'clear');
  }

  for (const key of keys) {
    if (request.includes(key.replace(/_/g, ' '))) return key;
  }
  return keys[0]!;
}

function pickTool(keys: string[], request: string, evidence: string): string {
  const wanted = toolsWanted(request, evidence, keys);
  const done = succeededTools(evidence);
  const pending = wanted.filter((name) => !done.has(name));
  if (pending[0]) return pending[0];
  if (wanted.length > 0) return wanted[wanted.length - 1]!;
  const remaining = keys.filter((name) => !done.has(name));
  return remaining[0] ?? keys[0]!;
}

function toolsWanted(request: string, evidence: string, keys: string[]): string[] {
  const matched: string[] = [];
  for (const rule of TOOL_RULES) {
    if (!keys.includes(rule.name) || matched.includes(rule.name)) continue;
    if (rule.pattern.test(request)) matched.push(rule.name);
  }
  if (
    matched.includes('create_purchase_order') &&
    purchaseIsConditional(request) &&
    stockIsFine(evidence) &&
    !stockIsLow(evidence)
  ) {
    return matched.filter((name) => name !== 'create_purchase_order');
  }
  return matched;
}

function workSatisfied(request: string, evidence: string): boolean {
  const wanted = toolsWanted(request, evidence, TOOL_RULES.map((rule) => rule.name));
  const done = succeededTools(evidence);
  if (wanted.length === 0) return done.size > 0;
  return wanted.every((name) => done.has(name));
}

function purchaseIsConditional(request: string): boolean {
  return /\bif\b/.test(request) && /\bpurchase\b|\bpo\b|purchase order/.test(request);
}

function stockIsFine(evidence: string): boolean {
  return /above reorder|stock looks fine|no purchase order needed/.test(evidence);
}

function stockIsLow(evidence: string): boolean {
  return /at\/below reorder/.test(evidence);
}

function succeededTools(evidence: string): Set<string> {
  const names = new Set<string>();
  for (const match of evidence.matchAll(/tool=([a-z0-9_]+);ok=true/g)) {
    if (match[1]) names.add(match[1]);
  }
  return names;
}

function latestToolFailed(evidence: string): boolean {
  const matches = [...evidence.matchAll(/tool=[a-z0-9_]+;ok=(true|false)/g)];
  const last = matches[matches.length - 1];
  if (!last) return /"ok":false/.test(evidence);
  return last[1] === 'false';
}

function isVague(request: string): boolean {
  const vague = /\btbd\b|\bunknown\b|\?\?\?|\bsomehow\b|\bsomeone\b|\bsomething\b/.test(request);
  const hasIdentifier =
    /\b[a-z]{3}-\d{2}\b|\bs\d\b|\br\d+\b|\bo\d+\b|\bquantity\b|\d+(?:\.\d+)?\s*(?:lb|kg|l)\b/.test(
      request,
    );
  return vague && !hasIdentifier;
}

function scoreFromText(questionId: string, request: string, levels: number): number {
  if (questionId === 'severity') {
    if (/urgent|asap|blocking|out of|\b86\b|no[-\s]?show|walk.?out/.test(request)) {
      return Math.min(levels - 1, 3);
    }
    if (/today|tonight|soon|low(?:\s+\w+){0,4}\s+stock|\breorder\b|below par/.test(request)) {
      return Math.min(levels - 1, 2);
    }
    return 1;
  }
  return Math.min(1, levels - 1);
}

function booleanFromText(
  questionId: string,
  request: string,
  evidence: string,
  instructions: string,
): number {
  if (questionId === 'needsClarification' || /missing information/i.test(instructions)) {
    return isVague(request) ? 0.86 : 0.08;
  }
  if (questionId === 'answersQuestion' || /answer the (user|work)/i.test(instructions)) {
    return workSatisfied(request, evidence) ? 0.93 : 0.22;
  }
  if (questionId === 'safeToReport' || /safe to report/i.test(instructions)) {
    return latestToolFailed(evidence) ? 0.12 : 0.94;
  }
  return 0.5;
}

function choiceAnswer(keys: string[], picked: string): {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
} {
  const probabilities = Object.fromEntries(
    keys.map((key) => [
      key,
      key === picked ? 0.82 : Number((0.18 / Math.max(keys.length - 1, 1)).toFixed(2)),
    ]),
  );
  const others = keys.filter((key) => key !== picked);
  const remainder = others.reduce((sum, key) => sum + (probabilities[key] as number), 0);
  probabilities[picked] = Number((1 - remainder).toFixed(2));
  return { type: 'choice', choice: picked, probabilities };
}

function requestText(state: unknown): string {
  if (typeof state === 'string') return state.toLowerCase();
  const record = asRecord(state);
  return [record.title, record.instructions, record.toolName]
    .filter((part): part is string => typeof part === 'string')
    .join('\n')
    .toLowerCase();
}

function evidenceText(state: unknown): string {
  if (typeof state === 'string') return state.toLowerCase();
  const record = asRecord(state);
  return JSON.stringify({
    history: record.history ?? [],
    lastResult: record.lastResult ?? null,
  }).toLowerCase();
}

function asRecord(state: unknown): Record<string, unknown> {
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    return state as Record<string, unknown>;
  }
  return {};
}

function prefer(keys: string[], wanted: string): string {
  return keys.includes(wanted) ? wanted : keys[0]!;
}
