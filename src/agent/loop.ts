import { randomUUID } from 'node:crypto';
import { createDefaultStore } from './store.js';
import type {
  AgentConfig,
  AgentResult,
  AgentStep,
  ApprovalStatus,
  ToolDefinition,
  ToolResult,
  WorkItem,
  WorkStore,
} from './types.js';
import { reviewToolCall } from '../jev/approve.js';
import { chooseNextAction, selectTool } from '../jev/tool-select.js';
import { triageWork } from '../jev/triage.js';
import { verifyCompletion } from '../jev/verify.js';
import { fillToolArguments } from '../llm/args.js';
import { toolsForLane } from '../tools/restaurant.js';

export interface RunWorkOptions extends AgentConfig {
  store?: WorkStore;
}

/**
 * Complete a handed-off work item.
 *
 * Loop ownership (TypeSafe / Jev guidance):
 * - Jev triages lane, picks next action, selects tools, approves calls, verifies
 * - Application code enforces permissions and executes tools
 * - Heuristic/LLM fills tool arguments (Jev does not invent args)
 */
export async function runWork(
  workInput: Omit<WorkItem, 'id'> & { id?: string },
  options: RunWorkOptions = {},
): Promise<AgentResult> {
  const work: WorkItem = {
    id: workInput.id ?? randomUUID(),
    title: workInput.title,
    instructions: workInput.instructions,
    context: workInput.context,
    createdAt: workInput.createdAt ?? new Date().toISOString(),
  };

  const store = options.store ?? createDefaultStore();
  const maxTurns = options.maxTurns ?? 6;
  const steps: AgentStep[] = [];
  const history: string[] = [];
  const artifacts: Record<string, unknown> = {};
  let lastResult: ToolResult | undefined;

  const triage = await triageWork(work, options);
  steps.push({
    turn: 0,
    action: 'select_tool',
    detail: `Triaged to ${triage.lane} (severity ${triage.severity.toFixed(2)})`,
    answers: triage.answers,
  });
  history.push(`triage:lane=${triage.lane};severity=${triage.severity}`);

  if (triage.needsClarification) {
    return {
      workId: work.id,
      status: 'needs_clarification',
      lane: triage.lane,
      severity: triage.severity,
      summary:
        'Critical details are missing. Please specify identifiers (SKU, staff, reservation, time, quantity) and resubmit.',
      steps,
      artifacts,
    };
  }

  const tools = toolsForLane(triage.lane);

  for (let turn = 1; turn <= maxTurns; turn++) {
    const { action, answers } = await chooseNextAction(work, history, options);

    if (action === 'ask_clarification') {
      steps.push({
        turn,
        action,
        detail: 'Agent requested clarification before acting.',
        answers,
      });
      return {
        workId: work.id,
        status: 'needs_clarification',
        lane: triage.lane,
        severity: triage.severity,
        summary: 'Need clarification from the requester before continuing.',
        steps,
        artifacts,
      };
    }

    if (action === 'escalate') {
      steps.push({
        turn,
        action,
        detail: 'Escalated to a human operator.',
        answers,
      });
      return {
        workId: work.id,
        status: 'escalated',
        lane: triage.lane,
        severity: triage.severity,
        summary: 'Work escalated due to risk or ambiguity.',
        steps,
        artifacts,
      };
    }

    if (action === 'complete') {
      const verification = await verifyCompletion(work, history, lastResult, options);
      steps.push({
        turn,
        action: 'verify',
        detail: verification.done
          ? 'Verification passed; work complete.'
          : 'Marked complete but verification soft-failed; returning best effort.',
        answers: verification.answers,
      });
      return {
        workId: work.id,
        status: verification.done ? 'completed' : 'failed',
        lane: triage.lane,
        severity: triage.severity,
        summary: lastResult?.summary ?? 'Marked complete with no tool evidence.',
        steps,
        artifacts,
      };
    }

    // select_tool path
    const selection = await selectTool(work, tools, history, options);
    const tool = resolveTool(tools, selection.toolName, selection.usedFallback);
    if (!tool) {
      steps.push({
        turn,
        action: 'blocked',
        toolName: selection.toolName,
        detail: selection.usedFallback
          ? `Confidence ${selection.confidence.toFixed(2)} is below the floor for ${selection.toolName}, and this lane has no read-only tool.`
          : 'No tools available for this lane.',
        answers: selection.answers,
      });
      return {
        workId: work.id,
        status: selection.usedFallback ? 'needs_clarification' : 'failed',
        lane: triage.lane,
        severity: triage.severity,
        summary: selection.usedFallback
          ? `Need clarification before running low-confidence tool ${selection.toolName}.`
          : 'No tools registered for the selected lane.',
        steps,
        artifacts,
      };
    }
    if (tool.name !== selection.toolName) {
      steps.push({
        turn,
        action: 'select_tool',
        toolName: tool.name,
        detail: `Confidence ${selection.confidence.toFixed(2)} is below the floor for ${selection.toolName}; using read-only ${tool.name} instead.`,
        answers: selection.answers,
      });
    }

    const input = await fillToolArguments(tool, work);
    let approvalStatus: ApprovalStatus | undefined;
    let approvalAnswers: Record<string, unknown> | undefined;

    if (tool.requiresApprovalReview) {
      const review = await reviewToolCall(tool.name, input, options);
      approvalAnswers = review.answers;
      if (review.status === 'user-approval') {
        if (options.onApprovalNeeded) {
          const decision = await options.onApprovalNeeded({
            toolName: tool.name,
            input,
            reason: review.reason,
          });
          if (decision === 'reject') {
            steps.push({
              turn,
              action: 'blocked',
              toolName: tool.name,
              approval: 'rejected',
              detail: review.reason,
              answers: approvalAnswers,
            });
            return {
              workId: work.id,
              status: 'failed',
              lane: triage.lane,
              severity: triage.severity,
              summary: `Rejected caution tool call: ${tool.name}`,
              steps,
              artifacts,
            };
          }
        } else {
          steps.push({
            turn,
            action: 'blocked',
            toolName: tool.name,
            approval: 'user-approval',
            detail: review.reason,
            answers: approvalAnswers,
          });
          return {
            workId: work.id,
            status: 'needs_approval',
            lane: triage.lane,
            severity: triage.severity,
            summary: `Paused for approval: ${tool.name}`,
            steps,
            artifacts,
            pendingApproval: {
              toolName: tool.name,
              input,
              reason: review.reason,
            },
          };
        }
      }
      approvalStatus = 'approved';
    }

    // Application-enforced execution (Jev never runs tools itself).
    const result = await tool.execute(input, { work, store });
    lastResult = result;
    artifacts[tool.name] = result.data ?? result;
    history.push(
      `tool=${tool.name};ok=${result.ok};summary=${result.summary}${result.ok ? ';updated' : ';failed'}`,
    );

    steps.push({
      turn,
      action: 'tool',
      toolName: tool.name,
      approval: approvalStatus,
      detail: result.summary,
      result,
      answers: {
        selection: selection.answers,
        ...(approvalAnswers ? { approval: approvalAnswers } : {}),
      },
    });

    const verification = await verifyCompletion(work, history, result, options);
    steps.push({
      turn,
      action: 'verify',
      detail: verification.done
        ? 'Post-tool verification passed.'
        : 'Verification incomplete; continuing loop.',
      answers: verification.answers,
    });

    if (verification.done && result.ok) {
      return {
        workId: work.id,
        status: 'completed',
        lane: triage.lane,
        severity: triage.severity,
        summary: result.summary,
        steps,
        artifacts,
      };
    }
  }

  return {
    workId: work.id,
    status: 'failed',
    lane: triage.lane,
    severity: triage.severity,
    summary: lastResult?.summary ?? 'Exceeded max turns without verified completion.',
    steps,
    artifacts,
  };
}

/**
 * Honor an explicit low-confidence choice by refusing to mutate.
 * Read-only tools still run. An unknown tool name falls back the same way.
 */
function resolveTool(
  tools: ToolDefinition[],
  toolName: string,
  lowConfidence: boolean,
): ToolDefinition | undefined {
  const selected = tools.find((tool) => tool.name === toolName);
  if (selected && (!lowConfidence || !selected.requiresApprovalReview)) return selected;
  return tools.find((tool) => !tool.requiresApprovalReview);
}
