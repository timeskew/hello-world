import type { AgentResult, AgentStep } from '../agent/types.js';

export function summarizeResult(result: AgentResult): string {
  const header = `[${result.status}] lane=${result.lane} severity=${result.severity.toFixed(2)}`;
  if (result.pendingApproval) {
    return `${header}\nPending approval for ${result.pendingApproval.toolName}: ${result.pendingApproval.reason}\n${result.summary}`;
  }
  return `${header}\n${result.summary}`;
}

export function formatSteps(steps: AgentStep[]): string {
  return steps
    .map((s) => {
      const tool = s.toolName ? ` tool=${s.toolName}` : '';
      const approval = s.approval ? ` approval=${s.approval}` : '';
      return `  ${s.turn}. ${s.action}${tool}${approval} — ${s.detail}`;
    })
    .join('\n');
}
