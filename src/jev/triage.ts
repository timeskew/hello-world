import type { AgentConfig, TriageResult, WorkItem, WorkLane } from '../agent/types.js';
import {
  choiceOf,
  jevEvaluate,
  probabilityOf,
  resolveEvaluationModel,
  scoreOf,
  toJsonState,
} from './client.js';

const LANES: Record<WorkLane, string> = {
  inventory: 'Stock levels, receiving, reorder points, supplier purchase orders',
  scheduling: 'Staff shifts, call-outs, coverage, roster changes',
  reservations: 'Guest bookings, party size, seating, cancellations',
  orders: 'Kitchen tickets, order status, expo board',
  ops: 'General restaurant operations notes and cross-cutting tasks',
  clarification: 'Work statement is too vague; ask the requester for missing details',
};

export async function triageWork(
  work: WorkItem,
  config: AgentConfig = {},
): Promise<TriageResult> {
  const model = resolveEvaluationModel(config);
  const result = await jevEvaluate(model, {
    state: toJsonState({
      title: work.title,
      instructions: work.instructions,
      context: work.context ?? {},
    }),
    questions: {
      lane: {
        type: 'choice',
        instructions: 'Which restaurant work lane should handle this task?',
        criteria: LANES,
      },
      severity: {
        type: 'score',
        instructions: 'How urgent is this for service tonight?',
        criteria: [
          'Can wait until next week',
          'Should be handled this week',
          "Needed for today's service",
          'Blocking service right now',
        ],
      },
      needsClarification: {
        type: 'boolean',
        instructions: 'Is critical information missing to complete this work safely?',
        criteria: {
          true: 'Key identifiers (item, person, time, quantity) are absent or ambiguous.',
          false: 'Enough detail exists to take a concrete action.',
        },
      },
    },
  });

  const lane = choiceOf(result.answers.lane) as WorkLane;
  const severity = scoreOf(result.answers.severity);
  const needsClarification =
    lane === 'clarification' ||
    probabilityOf(result.answers.needsClarification) >=
      (config.verifyThreshold ?? 0.7);

  return {
    lane,
    severity,
    needsClarification,
    answers: result.answers as unknown as Record<string, unknown>,
  };
}
