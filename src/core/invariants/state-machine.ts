import type { UiMessageChunk } from '../chunks';
import type { Violation } from '../types';
import { getInvariant } from './definitions';

type ToolLifecycleChunk = Extract<
  UiMessageChunk,
  {
    type:
      | 'tool-input-start'
      | 'tool-input-delta'
      | 'tool-input-available'
      | 'tool-input-error'
      | 'tool-output-available'
      | 'tool-output-error'
      | 'tool-output-denied';
  }
>;

interface ToolCallState {
  inputStarted: boolean;
  inputConcluded: boolean;
  outputDone: boolean;
}

// Input identity of a tool lifecycle, taken from its tool-input-available chunk; JSON key order is
// part of the signature, which is fine because a replay re-emits the identical value. Unserializable
// inputs (e.g. circular payloads) have no signature: they never match, so replay detection with such
// a payload is skipped rather than crashing the validator on hostile input.
function inputSignatureOf(
  chunk: Extract<ToolLifecycleChunk, { type: 'tool-input-available' }>,
): string | undefined {
  try {
    return JSON.stringify([chunk.toolName ?? null, chunk.input ?? null]);
  } catch {
    return undefined;
  }
}

export class UiStreamStateMachine {
  private startSeen = false;
  private errorSeen = false;
  private finishSeen = false;
  private finishStepCount = 0;
  private stepCount = 0;
  // -1 is the implicit region before the first start-step; violations there report step null
  private step = -1;
  private readonly openSteps = new Set<number>();
  private readonly toolCalls = new Map<string, ToolCallState>();
  // toolCallId -> step where the call first delivered output (available, error, or denied)
  private readonly completedToolCallSteps = new Map<string, number>();
  private readonly openTextParts = new Set<string>();
  private readonly seenTextPartIds = new Set<string>();
  private readonly openReasoningParts = new Set<string>();
  // toolCallId -> input signature of the most recent tool-input-available for that call
  private readonly lastInputSignatures = new Map<string, string>();
  // toolCallId -> input signature of the lifecycle that delivered output in an earlier step
  private readonly closedInputSignatures = new Map<string, string>();
  private toolCallCount = 0;
  private textPartCount = 0;

  feed(chunk: UiMessageChunk, chunkIndex: number): Violation[] {
    const violations: Violation[] = [];

    // see INV-07: error terminates the stream, so later chunks are counted and nothing else runs
    if (this.errorSeen) {
      violations.push(
        this.violation(
          'INV-07',
          `chunk of type "${chunk.type}" arrived after the error chunk; error terminates the stream`,
          chunkIndex,
          null,
          null,
        ),
      );
      if (!this.startSeen && chunk.type !== 'start') {
        violations.push(
          this.violation(
            'INV-10',
            `chunk of type "${chunk.type}" arrived before the leading start chunk`,
            chunkIndex,
            null,
            null,
          ),
        );
      }
      return violations;
    }

    // finish terminates the stream the same way error does (INV-06); a repeated finish keeps its
    // specific duplicate message from handleFinish instead of this generic one
    if (this.finishSeen && chunk.type !== 'finish') {
      violations.push(
        this.violation(
          'INV-06',
          `chunk of type "${chunk.type}" arrived after the finish chunk; finish terminates the stream`,
          chunkIndex,
          this.step,
          null,
        ),
      );
      if (!this.startSeen && chunk.type !== 'start') {
        violations.push(
          this.violation(
            'INV-10',
            `chunk of type "${chunk.type}" arrived before the leading start chunk`,
            chunkIndex,
            null,
            null,
          ),
        );
      }
      return violations;
    }

    if (!this.startSeen && chunk.type !== 'start') {
      violations.push(
        this.violation(
          'INV-10',
          `chunk of type "${chunk.type}" arrived before the leading start chunk`,
          chunkIndex,
          null,
          null,
        ),
      );
    }

    switch (chunk.type) {
      case 'start': {
        this.startSeen = true;
        break;
      }
      case 'error': {
        this.errorSeen = true;
        break;
      }
      case 'start-step': {
        // steps are 1-based; chunks before the first start-step are step 0 in the differ and null in violations
        this.stepCount += 1;
        this.step = this.stepCount;
        this.openSteps.add(this.step);
        break;
      }
      case 'finish-step': {
        this.finishStepCount += 1;
        violations.push(...this.closeStep(chunkIndex));
        break;
      }
      case 'finish': {
        violations.push(...this.handleFinish(chunkIndex));
        break;
      }
      case 'text-start': {
        const key = `${this.step}:${chunk.id}`;
        if (this.seenTextPartIds.has(key)) {
          violations.push(
            this.violation(
              'INV-08',
              `text-start for text part "${chunk.id}" emitted twice in step ${this.step}`,
              chunkIndex,
              this.step,
              null,
            ),
          );
        } else {
          this.seenTextPartIds.add(key);
          this.openTextParts.add(key);
          this.textPartCount += 1;
        }
        break;
      }
      case 'text-delta': {
        const key = `${this.step}:${chunk.id}`;
        if (!this.openTextParts.has(key)) {
          violations.push(
            this.violation(
              'INV-08',
              `text-delta for text part "${chunk.id}" has no open text-start in step ${this.step}`,
              chunkIndex,
              this.step,
              null,
            ),
          );
        }
        break;
      }
      case 'text-end': {
        const key = `${this.step}:${chunk.id}`;
        if (!this.openTextParts.has(key)) {
          violations.push(
            this.violation(
              'INV-08',
              `text-end for text part "${chunk.id}" has no open text-start in step ${this.step}`,
              chunkIndex,
              this.step,
              null,
            ),
          );
        } else {
          this.openTextParts.delete(key);
        }
        break;
      }
      case 'reasoning-start': {
        this.openReasoningParts.add(`${this.step}:${chunk.id}`);
        break;
      }
      case 'reasoning-delta': {
        // no invariant governs reasoning ordering; deltas are accepted without state changes
        break;
      }
      case 'reasoning-end': {
        this.openReasoningParts.delete(`${this.step}:${chunk.id}`);
        break;
      }
      case 'tool-input-start':
      case 'tool-input-delta':
      case 'tool-input-available':
      case 'tool-input-error':
      case 'tool-output-available':
      case 'tool-output-error':
      case 'tool-output-denied': {
        violations.push(...this.handleToolChunk(chunk, chunkIndex));
        break;
      }
      default: {
        // data-*, raw, source-*, file, abort, message-metadata, tool-approval-request:
        // structurally accepted; they do not drive state
        break;
      }
    }

    return violations;
  }

  getStats(): { steps: number; toolCalls: number; textParts: number } {
    return {
      steps: this.stepCount,
      toolCalls: this.toolCallCount,
      textParts: this.textPartCount,
    };
  }

  private handleToolChunk(chunk: ToolLifecycleChunk, chunkIndex: number): Violation[] {
    const violations: Violation[] = [];
    const toolCallId = chunk.toolCallId;
    const key = `${this.step}:${toolCallId}`;
    let state = this.toolCalls.get(key);
    if (state === undefined) {
      state = { inputStarted: false, inputConcluded: false, outputDone: false };
      this.toolCalls.set(key, state);
      this.toolCallCount += 1;
    }

    const closedAtStep = this.completedToolCallSteps.get(toolCallId);
    if (
      closedAtStep !== undefined &&
      closedAtStep < this.step &&
      this.isAncestorReplay(chunk, toolCallId)
    ) {
      // see vercel/ai#11415: replaying a completed call's lifecycle in a later step resurrects the
      // ancestor. A reused provider toolCallId re-opened with a fresh tool-input-start and NEW
      // arguments is a legitimate second invocation instead (vercel/ai#18831), so a replay is
      // recognized by input identity on tool-input-available, not by the id alone.
      violations.push(
        this.violation(
          'INV-05',
          `chunk "${chunk.type}" re-emits tool call "${toolCallId}" at step ${this.step}; ` +
            `the call already closed at step ${closedAtStep} with the same input`,
          chunkIndex,
          this.step,
          toolCallId,
        ),
      );
      this.applyToolTransitions(chunk, state);
      return violations;
    }

    switch (chunk.type) {
      case 'tool-input-start': {
        if (state.inputStarted || state.inputConcluded) {
          violations.push(
            this.violation(
              'INV-04',
              `duplicate tool-input-start for tool call "${toolCallId}" at step ${this.step}; the call is already opened or input-available in this step`,
              chunkIndex,
              this.step,
              toolCallId,
            ),
          );
        }
        break;
      }
      case 'tool-input-delta': {
        // INV-02 is emitted eagerly per delta, so a later tool-input-start cannot retroactively
        // clear it; the #18831 stream is exactly deltas without start
        if (state.inputConcluded) {
          violations.push(
            this.violation(
              'INV-09',
              `tool-input-delta for tool call "${toolCallId}" arrived after tool-input-available in step ${this.step}`,
              chunkIndex,
              this.step,
              toolCallId,
            ),
          );
        } else if (!state.inputStarted) {
          violations.push(
            this.violation(
              'INV-02',
              `tool-input-delta for tool call "${toolCallId}" references a step ${this.step} call whose tool-input-start was never emitted in that step`,
              chunkIndex,
              this.step,
              toolCallId,
            ),
          );
        }
        break;
      }
      case 'tool-input-available': {
        if (!state.inputStarted) {
          violations.push(
            this.violation(
              'INV-02',
              `tool-input-available for tool call "${toolCallId}" references a step ${this.step} call whose tool-input-start was never emitted in that step`,
              chunkIndex,
              this.step,
              toolCallId,
            ),
          );
        }
        break;
      }
      case 'tool-input-error': {
        // input-error also concludes the input phase, so it suppresses a spurious INV-03 at close
        break;
      }
      case 'tool-output-available': {
        if (!state.inputStarted && !state.inputConcluded) {
          // see vercel/ai#21548; INV-01 is the specific code for output-before-input, so INV-02 is
          // not also emitted for this chunk even though INV-02's definition lists tool-output-available
          violations.push(
            this.violation(
              'INV-01',
              `tool-output-available for tool call "${toolCallId}" arrived with no tool-input-start or tool-input-available in step ${this.step}`,
              chunkIndex,
              this.step,
              toolCallId,
            ),
          );
        }
        break;
      }
      default: {
        // tool-output-error / tool-output-denied carry no invariant of their own
        break;
      }
    }

    this.applyToolTransitions(chunk, state);
    return violations;
  }

  /**
   * True when this chunk re-delivers, in a later step, the exact input of a lifecycle that already
   * delivered output in an earlier step (a vercel/ai#11415 ancestor replay). Only
   * tool-input-available carries the payload the comparison keys on, so a replay is confirmed at
   * that chunk; a reused id with fresh arguments is a new invocation and returns false.
   */
  private isAncestorReplay(chunk: ToolLifecycleChunk, toolCallId: string): boolean {
    if (chunk.type !== 'tool-input-available') {
      return false;
    }
    const closedSignature = this.closedInputSignatures.get(toolCallId);
    return closedSignature !== undefined && closedSignature === inputSignatureOf(chunk);
  }

  private applyToolTransitions(chunk: ToolLifecycleChunk, state: ToolCallState): void {
    switch (chunk.type) {
      case 'tool-input-start': {
        state.inputStarted = true;
        break;
      }
      case 'tool-input-available': {
        state.inputConcluded = true;
        const signature = inputSignatureOf(chunk);
        if (signature !== undefined) {
          this.lastInputSignatures.set(chunk.toolCallId, signature);
        }
        break;
      }
      case 'tool-input-error': {
        state.inputConcluded = true;
        break;
      }
      case 'tool-output-available':
      case 'tool-output-error':
      case 'tool-output-denied': {
        state.outputDone = true;
        const closedSignature = this.lastInputSignatures.get(chunk.toolCallId);
        if (closedSignature !== undefined) {
          this.closedInputSignatures.set(chunk.toolCallId, closedSignature);
        }
        const existing = this.completedToolCallSteps.get(chunk.toolCallId);
        if (existing === undefined || this.step < existing) {
          this.completedToolCallSteps.set(chunk.toolCallId, this.step);
        }
        break;
      }
      default: {
        break;
      }
    }
  }

  private closeStep(chunkIndex: number): Violation[] {
    const violations: Violation[] = [];
    const stepPrefix = `${this.step}:`;

    const openPartIds: string[] = [];
    for (const key of this.openTextParts) {
      if (key.startsWith(stepPrefix)) {
        openPartIds.push(key.slice(stepPrefix.length));
      }
    }
    for (const key of this.openReasoningParts) {
      if (key.startsWith(stepPrefix)) {
        openPartIds.push(key.slice(stepPrefix.length));
      }
    }
    if (openPartIds.length > 0) {
      violations.push(
        this.violation(
          'INV-06',
          `finish-step closed step ${this.step} while text/reasoning part(s) ${openPartIds
            .map((id) => `"${id}"`)
            .join(', ')} were still open`,
          chunkIndex,
          this.step,
          null,
        ),
      );
    }

    // open tool inputs at step close are INV-03, the specific invariant, so INV-06 is not doubled
    for (const [key, state] of this.toolCalls) {
      if (!key.startsWith(stepPrefix)) {
        continue;
      }
      if (state.inputStarted && !state.inputConcluded) {
        const toolCallId = key.slice(stepPrefix.length);
        violations.push(
          this.violation(
            'INV-03',
            `tool call "${toolCallId}" opened with tool-input-start at step ${this.step} never reached tool-input-available before the step closed`,
            chunkIndex,
            this.step,
            toolCallId,
          ),
        );
      }
    }

    // the step boundary closes open text/reasoning parts, mirroring the SDK reducer
    this.closePartsOfStep(stepPrefix);
    this.openSteps.delete(this.step);
    return violations;
  }

  private handleFinish(chunkIndex: number): Violation[] {
    const violations: Violation[] = [];

    if (this.finishSeen) {
      violations.push(
        this.violation(
          'INV-06',
          'finish chunk emitted more than once',
          chunkIndex,
          this.step,
          null,
        ),
      );
    }
    if (this.finishStepCount === 0) {
      violations.push(
        this.violation(
          'INV-06',
          'finish arrived before any finish-step chunk',
          chunkIndex,
          this.step,
          null,
        ),
      );
    }
    if (this.openSteps.size > 0) {
      const openStepList = [...this.openSteps].sort((a, b) => a - b).join(', ');
      violations.push(
        this.violation(
          'INV-06',
          `finish arrived while step(s) ${openStepList} were still open (missing finish-step)`,
          chunkIndex,
          this.step,
          null,
        ),
      );
    }

    for (const [key, state] of this.toolCalls) {
      if (state.inputStarted && !state.inputConcluded) {
        const separator = key.indexOf(':');
        const step = Number(key.slice(0, separator));
        const toolCallId = key.slice(separator + 1);
        violations.push(
          this.violation(
            'INV-03',
            `tool call "${toolCallId}" opened with tool-input-start at step ${step} never reached tool-input-available before the stream finished`,
            chunkIndex,
            step,
            toolCallId,
          ),
        );
      }
    }

    this.finishSeen = true;
    return violations;
  }

  private closePartsOfStep(stepPrefix: string): void {
    for (const key of this.openTextParts) {
      if (key.startsWith(stepPrefix)) {
        this.openTextParts.delete(key);
      }
    }
    for (const key of this.openReasoningParts) {
      if (key.startsWith(stepPrefix)) {
        this.openReasoningParts.delete(key);
      }
    }
  }

  private violation(
    code: string,
    message: string,
    chunkIndex: number,
    step: number | null,
    toolCallId: string | null,
  ): Violation {
    return {
      code,
      message,
      issue: getInvariant(code)?.issue ?? null,
      chunkIndex,
      // step -1 is the implicit region before the first start-step and is reported as null
      step: step === null || step < 0 ? null : step,
      toolCallId,
    };
  }
}
