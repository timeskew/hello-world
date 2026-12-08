import type {
  AgentConfig,
  NextAction,
  ToolDefinition,
  ToolSelection,
  WorkItem,
} from '../agent/types.js';
import {
  choiceOf,
  choiceProbability,
  jevEvaluate,
  resolveEvaluationModel,
  toJsonState,
} from './client.js';

export async function chooseNextAction(
  work: WorkItem,
  history: string[],
  config: AgentConfig = {},
): Promise<{ action: NextAction; answers: Record<string, unknown> }> {
  const model = resolveEvaluationModel(config);
  const result = await jevEvaluate(model, {
    state: toJsonState({
      title: work.title,
      instructions: work.instructions,
      history,
    }),
    questions: {
      nextAction: {
        type: 'choice',
        instructions: 'What should the agent do next?',
        criteria: {
          select_tool: 'Enough detail exists; pick and run a tool.',
          ask_clarification: 'Need information from the requester before acting.',
          complete: 'Evidence shows the work item is already satisfied.',
          escalate: 'Risk or ambiguity requires a human operator.',
        },
      },
    },
  });

  return {
    action: choiceOf(result.answers.nextAction) as NextAction,
    answers: result.answers as unknown as Record<string, unknown>,
  };
}

export async function selectTool(
  work: WorkItem,
  tools: ToolDefinition[],
  history: string[],
  config: AgentConfig = {},
): Promise<ToolSelection> {
  const model = resolveEvaluationModel(config);
  const criteria = Object.fromEntries(
    tools.map((t) => [t.name, t.description]),
  );

  const result = await jevEvaluate(model, {
    state: toJsonState({
      title: work.title,
      instructions: work.instructions,
      history,
      availableTools: tools.map((t) => t.name),
    }),
    questions: {
      tool: {
        type: 'choice',
        instructions: 'Which tool should run next to advance this work?',
        criteria,
      },
    },
  });

  const answer = result.answers.tool;
  const toolName = choiceOf(answer);
  const fromProvider = (
    result.providerMetadata as { typesafe?: { confidence?: Record<string, number> } } | undefined
  )?.typesafe?.confidence?.tool;
  // A missing distribution means the evaluator committed to a choice without
  // saying how sure it was. That is not the same as low confidence.
  const confidence = choiceProbability(answer) ?? (typeof fromProvider === 'number' ? fromProvider : 1);

  const floor = config.choiceConfidenceFloor ?? 0.55;
  return {
    toolName,
    confidence,
    usedFallback: confidence < floor,
    answers: result.answers as unknown as Record<string, unknown>,
  };
}
