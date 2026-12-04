import type { ReleaseBudget, ReleaseReport } from '../contracts.js';
import type { Execution } from './execution.js';
import type { BudgetSampleTiming } from './managed-startup-timing.js';
import type { BudgetSampleTransfer, ManagedState } from './managed-state-contracts.js';
import type { ManagedSlot } from './managed-slot-contracts.js';

export interface ManagedSession {
  readonly slot: ManagedSlot;
  readonly command: 'check' | 'publish' | 'verify';
  readonly state: ManagedState;
  readonly budget: {
    sample(timing?: BudgetSampleTiming, transfer?: BudgetSampleTransfer): Promise<void>;
    summary(): ReleaseBudget;
  };
  readonly execution: Execution;
  readonly steps: ReleaseReport['steps'];
  persist(): Promise<void>;
  assertClosed(): Promise<void>;
  assertStopped(): Promise<void>;
  executionAt(cwd: string): Execution;
}
