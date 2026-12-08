/**
 * Demo: hand several restaurant ops tasks to the Jev work agent.
 * Runs fully offline via the heuristic evaluator unless credentials are set.
 */
import { runWork } from '../src/index.js';
import { summarizeResult, formatSteps } from '../src/llm/summarize.js';

const jobs = [
  {
    title: 'Low tomato stock',
    instructions:
      'Check inventory for TOM-01. If below reorder, draft a purchase order for low-stock items.',
  },
  {
    title: 'Friday call-out',
    instructions: 'Reassign Fri-eve from s1 to s2 because Maya called out.',
    context: { fromStaffId: 's1', toStaffId: 's2', shift: 'Fri-eve' },
  },
  {
    title: 'Cancel a booking',
    instructions: 'Cancel reservation r100 for the Nguyen party.',
  },
  {
    title: 'Bump expo',
    instructions: 'Mark order o200 ready for table 12.',
  },
  {
    title: 'Walk-in note',
    instructions: 'Log a note that the walk-in cooler was cleaned after close.',
  },
];

for (const job of jobs) {
  console.log(`\n=== Handing off: ${job.title} ===`);
  const result = await runWork(job, {
    useMockEvaluator: true,
    // Auto-approve caution tools in the demo so the full loop is visible.
    onApprovalNeeded: async () => 'approve',
  });
  console.log(summarizeResult(result));
  console.log(formatSteps(result.steps));
}
