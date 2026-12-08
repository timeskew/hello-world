import {
  experimental_evaluate as evaluate,
  type Experimental_EvaluationModel as EvaluationModel,
} from 'ai';
import { typeSafeAi } from '@ai-sdk/typesafe-ai';
import { Experimental_EvaluationMockModelV4 as MockEvaluationModel } from 'ai/test';
import type { AgentConfig } from '../agent/types.js';
import { createHeuristicEvaluator } from './heuristic.js';

export type EvaluateQuestions = Parameters<typeof evaluate>[0]['questions'];

/** JSON-compatible evaluation state (AI SDK rejects plain `unknown` records). */
export type JsonState =
  | string
  | number
  | boolean
  | null
  | JsonState[]
  | { [key: string]: JsonState };

export interface EvaluateCall {
  state: JsonState;
  questions: EvaluateQuestions;
}

export function toJsonState(value: unknown): JsonState {
  return JSON.parse(JSON.stringify(value)) as JsonState;
}

export function resolveEvaluationModel(
  config: AgentConfig = {},
): EvaluationModel | string {
  if (config.evaluationModel) {
    return config.evaluationModel;
  }

  if (config.useMockEvaluator || shouldUseMock()) {
    return createHeuristicEvaluator() as unknown as EvaluationModel;
  }

  if (process.env.TYPESAFE_AI_API_KEY) {
    return typeSafeAi.evaluationModel('jev-latest');
  }

  return 'typesafe-ai/jev';
}

export function shouldUseMock(): boolean {
  if (process.env.JEV_WORK_MODE === 'mock') return true;
  if (process.env.JEV_WORK_MODE === 'live') return false;
  const hasGateway =
    Boolean(process.env.AI_GATEWAY_API_KEY) ||
    Boolean(process.env.VERCEL_OIDC_TOKEN);
  const hasTypeSafe = Boolean(process.env.TYPESAFE_AI_API_KEY);
  return !hasGateway && !hasTypeSafe;
}

export async function jevEvaluate(
  model: EvaluationModel | string,
  call: EvaluateCall,
) {
  return evaluate({
    model,
    state: call.state as Parameters<typeof evaluate>[0]['state'],
    questions: call.questions,
  });
}

export function choiceOf(
  answer: { type: string; choice?: string },
): string {
  if (answer.type !== 'choice' || typeof answer.choice !== 'string') {
    throw new Error(`Expected choice answer, got ${answer.type}`);
  }
  return answer.choice;
}

export function scoreOf(answer: { type: string; score?: number }): number {
  if (answer.type !== 'score' || typeof answer.score !== 'number') {
    throw new Error(`Expected score answer, got ${answer.type}`);
  }
  return answer.score;
}

export function probabilityOf(
  answer: { type: string; probability?: number },
): number {
  if (answer.type !== 'boolean' || typeof answer.probability !== 'number') {
    throw new Error(`Expected boolean answer, got ${answer.type}`);
  }
  return answer.probability;
}

/** Selected-option probability, when the evaluator returned a distribution. */
export function choiceProbability(answer: {
  type: string;
  choice?: string;
  probabilities?: Record<string, number>;
}): number | undefined {
  if (answer.type !== 'choice' || typeof answer.choice !== 'string') return undefined;
  const value = answer.probabilities?.[answer.choice];
  return typeof value === 'number' ? value : undefined;
}

/** Fixed-answer mock for unit tests that assert branching, not Jev quality. */
export function fixedAnswerModel(
  answers: Record<string, unknown>,
): EvaluationModel {
  return new MockEvaluationModel({
    doEvaluate: async () => ({
      answers: answers as never,
      warnings: [],
    }),
  });
}
