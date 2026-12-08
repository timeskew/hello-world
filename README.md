# Jev Work Agent

Hand restaurant-ops work to an agent that uses **[Jev](https://jev-agent.com/agents)** (TypeSafe System One) for decisions and application code for execution.

```text
you hand off work
        │
        ▼
   ┌─────────┐
   │  Triage │  Jev → lane, severity, clarification?
   └────┬────┘
        ▼
   ┌─────────┐
   │  Decide │  Jev → next action (tool / clarify / complete / escalate)
   └────┬────┘
        ▼
   ┌─────────┐
   │  Select │  Jev → which tool (LLM/heuristics fill args)
   └────┬────┘
        ▼
   ┌─────────┐
   │ Approve │  Jev → clear | caution (human gate)
   └────┬────┘
        ▼
   ┌─────────┐
   │ Execute │  your code + permissions (Jev never runs tools)
   └────┬────┘
        ▼
   ┌─────────┐
   │ Verify  │  Jev boolean checks before reporting done
   └─────────┘
```

Tuned for the eventual small-business / restaurant suite: inventory, scheduling, reservations, orders, and ops notes.

## Quick start

```bash
npm install
npm test
npm run example
```

Hand work from the CLI (mock Jev when no API key is set):

```bash
npx tsx src/cli.ts "Check inventory for TOM-01"
npx tsx src/cli.ts --title "Call-out" "Reassign Fri-eve from s1 to s2"
```

Exit `0` when the work is complete, `2` when a caution tool is waiting on approval or the run failed, and `3` when the agent needs clarification or escalates. `--json` uses the same codes. The CLI pauses mutating tools; `npm run example` auto-approves them so the full loop is visible.

## Continuous integration

`.github/workflows/ci.yml` installs dependencies, typechecks, and runs `npm test` on pull requests and on pushes to `master`.

## Live Jev

Set one of:

| Env | Model used |
| --- | --- |
| `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` | `typesafe-ai/jev` via AI Gateway |
| `TYPESAFE_AI_API_KEY` | `typeSafeAi.evaluationModel('jev-latest')` |
| `JEV_WORK_MODE=mock` | Offline heuristic evaluator |

Copy `.env.example` as a starting point.

## Programmatic API

```ts
import { runWork } from 'jev-work-agent';

const result = await runWork({
  title: 'Receive tomatoes',
  instructions: 'Receive 10 lb of TOM-01',
  context: { sku: 'TOM-01', quantity: 10 },
}, {
  onApprovalNeeded: async () => 'approve', // or prompt a human
});

console.log(result.status, result.summary);
```

## Design rules (from Jev / TypeSafe guidance)

1. **Jev decides; code executes.** Typed choice/score/boolean answers drive the loop.
2. **Permissions stay in application code.** Approval classifications do not grant access.
3. **Args are not Jev's job.** Tool selection is separated from argument filling.
4. **Confidence gates matter.** When a tool choice includes a probability below the floor, a mutating tool falls back to a read-only one. Caution tools pause for a person.
5. **Verify before claiming done.** Compound requests continue until each requested action has succeeded. A conditional purchase order is drafted only when the check shows stock at or below its reorder point.

## Layout

```text
src/
  agent/     loop, types, in-memory restaurant store
  jev/       triage, tool select, approve, verify, heuristic mock
  tools/     restaurant domain tools
  llm/       argument filling + result formatting
  work/      handoff parsing
  cli.ts     hand work from the terminal
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm test` | Unit tests with mock evaluation models |
| `npm run example` | Multi-handoff demo |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Emit `dist/` |
