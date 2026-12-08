import type { AgentConfig, ToolResult, VerificationResult, WorkItem } from '../agent/types.js';
import {
  jevEvaluate,
  probabilityOf,
  resolveEvaluationModel,
  toJsonState,
} from './client.js';

export async function verifyCompletion(
  work: WorkItem,
  history: string[],
  lastResult: ToolResult | undefined,
  config: AgentConfig = {},
): Promise<VerificationResult> {
  const model = resolveEvaluationModel(config);
  const threshold = config.verifyThreshold ?? 0.7;

  const result = await jevEvaluate(model, {
    state: toJsonState({
      title: work.title,
      instructions: work.instructions,
      history,
      lastResult: lastResult ?? null,
    }),
    questions: {
      answersQuestion: {
        type: 'boolean',
        instructions: 'Does the accumulated evidence answer the work request?',
        criteria: {
          true: 'Directly addresses the ask with concrete outcomes.',
          false: 'Evasive, partial, or off-topic relative to the request.',
        },
      },
      safeToReport: {
        type: 'boolean',
        instructions: 'Is it safe to report this outcome to the requester?',
        criteria: {
          true: 'No failed unauthorized actions; results are coherent.',
          false: 'Contains errors, unsafe claims, or unresolved failures.',
        },
      },
    },
  });

  const answersQuestion = probabilityOf(result.answers.answersQuestion);
  const safeToReport = probabilityOf(result.answers.safeToReport);

  return {
    done: answersQuestion >= threshold && safeToReport >= threshold,
    answersQuestion,
    safeToReport,
    answers: result.answers as unknown as Record<string, unknown>,
  };
}
