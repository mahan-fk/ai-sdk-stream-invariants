export interface InvariantDefinition {
  code: string;
  id: string;
  description: string;
  issue: string | null;
}

export const INVARIANTS: readonly InvariantDefinition[] = [
  {
    code: 'INV-01',
    id: 'tool-output-before-input',
    description:
      'tool-output-available for a (step, toolCallId) with no open tool-input-start in that step',
    issue: 'https://github.com/vercel/ai/issues/21548',
  },
  {
    code: 'INV-02',
    id: 'tool-chunk-without-start',
    description:
      'tool-input-delta / tool-input-available referencing a (step, toolCallId) whose tool-input-start was never emitted in that step',
    issue: 'https://github.com/vercel/ai/issues/18831',
  },
  {
    code: 'INV-03',
    id: 'tool-input-never-available',
    description:
      'tool-input-start opened but no tool-input-available before the step closes (finish-step or finish)',
    issue: null,
  },
  {
    code: 'INV-04',
    id: 'duplicate-tool-input-start',
    description:
      'tool-input-start for a (step, toolCallId) already opened or already input-available in the same step',
    issue: null,
  },
  {
    code: 'INV-05',
    id: 'ancestor-tool-resurrected',
    description:
      'tool lifecycle chunks for a toolCallId already closed in an earlier step re-emitted in a later step of the same stream',
    issue: 'https://github.com/vercel/ai/issues/11415',
  },
  {
    code: 'INV-06',
    id: 'step-not-closed-finish-order',
    description:
      'finish-step while parts of that step are still open; finish while any step is open; finish before any finish-step; finish emitted twice',
    issue: null,
  },
  {
    code: 'INV-07',
    id: 'chunks-after-error',
    description: 'any chunk after error (error terminates the stream)',
    issue: null,
  },
  {
    code: 'INV-08',
    id: 'text-delta-outside-text',
    description:
      'text-delta/text-end without a matching open text-start (same step, same id); text-start twice for the same id in one step',
    issue: null,
  },
  {
    code: 'INV-09',
    id: 'tool-input-delta-after-available',
    description:
      'tool-input-delta after that tool call reached tool-input-available in the same step',
    issue: null,
  },
  {
    code: 'INV-10',
    id: 'chunk-before-start',
    description:
      'any non-start chunk before the start chunk (the protocol requires a leading start chunk)',
    issue: null,
  },
  {
    code: 'INV-11',
    id: 'unknown-chunk-type',
    description: 'unknown chunk type (only emitted when opts.strictUnknown is true)',
    issue: null,
  },
];

const INVARIANTS_BY_CODE = new Map<string, InvariantDefinition>(
  INVARIANTS.map((invariant) => [invariant.code, invariant] as const),
);

export function getInvariant(code: string): InvariantDefinition | undefined {
  return INVARIANTS_BY_CODE.get(code);
}
