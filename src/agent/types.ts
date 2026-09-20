import type { Experimental_EvaluationModel as EvaluationModel } from 'ai';

/** A unit of work handed to the agent. */
export interface WorkItem {
  id: string;
  title: string;
  instructions: string;
  context?: Record<string, unknown>;
  createdAt?: string;
}

export type WorkLane =
  | 'inventory'
  | 'scheduling'
  | 'reservations'
  | 'orders'
  | 'ops'
  | 'clarification';

export type NextAction =
  | 'select_tool'
  | 'ask_clarification'
  | 'complete'
  | 'escalate';

export type ApprovalStatus = 'approved' | 'user-approval' | 'rejected';

export interface ToolDefinition<TInput = Record<string, unknown>> {
  name: string;
  description: string;
  lane: WorkLane | 'shared';
  /** When true, Jev always reviews before execution. */
  requiresApprovalReview: boolean;
  inputSchema: {
    type: 'object';
    properties: Record<string, { type: string; description?: string }>;
    required?: string[];
  };
  execute: (input: TInput, ctx: ToolContext) => Promise<ToolResult>;
}

export interface ToolContext {
  work: WorkItem;
  store: WorkStore;
}

export interface ToolResult {
  ok: boolean;
  summary: string;
  data?: unknown;
  error?: string;
}

export interface AgentStep {
  turn: number;
  action: NextAction | 'tool' | 'verify' | 'blocked';
  detail: string;
  toolName?: string;
  approval?: ApprovalStatus;
  result?: ToolResult;
  answers?: Record<string, unknown>;
}

export interface AgentResult {
  workId: string;
  status: 'completed' | 'needs_clarification' | 'needs_approval' | 'escalated' | 'failed';
  lane: WorkLane;
  severity: number;
  summary: string;
  steps: AgentStep[];
  artifacts: Record<string, unknown>;
  pendingApproval?: {
    toolName: string;
    input: Record<string, unknown>;
    reason: string;
  };
}

export interface AgentConfig {
  /** Evaluation model. Defaults to Gateway `typesafe-ai/jev` or mock. */
  evaluationModel?: EvaluationModel | string;
  /** Max tool turns before forced stop. */
  maxTurns?: number;
  /** Minimum selected-option probability to trust a Jev choice. */
  choiceConfidenceFloor?: number;
  /** Boolean P(true) threshold for verification checks. */
  verifyThreshold?: number;
  /** When true (default in tests / no credentials), use heuristic mock Jev. */
  useMockEvaluator?: boolean;
  /** Optional hook when caution tools need a human. */
  onApprovalNeeded?: (pending: NonNullable<AgentResult['pendingApproval']>) => Promise<'approve' | 'reject'>;
}

export interface WorkStore {
  inventory: InventoryItem[];
  staff: StaffMember[];
  reservations: Reservation[];
  orders: Order[];
  notes: string[];
}

export interface InventoryItem {
  sku: string;
  name: string;
  quantity: number;
  unit: string;
  reorderAt: number;
}

export interface StaffMember {
  id: string;
  name: string;
  role: string;
  shifts: string[];
}

export interface Reservation {
  id: string;
  guestName: string;
  partySize: number;
  time: string;
  status: 'booked' | 'seated' | 'cancelled' | 'no_show';
}

export interface Order {
  id: string;
  table: string;
  items: string[];
  status: 'open' | 'preparing' | 'ready' | 'served' | 'closed';
}

export interface TriageResult {
  lane: WorkLane;
  severity: number;
  needsClarification: boolean;
  answers: Record<string, unknown>;
}

export interface ToolSelection {
  toolName: string;
  confidence: number;
  usedFallback: boolean;
  answers: Record<string, unknown>;
}

export interface VerificationResult {
  done: boolean;
  answersQuestion: number;
  safeToReport: number;
  answers: Record<string, unknown>;
}
