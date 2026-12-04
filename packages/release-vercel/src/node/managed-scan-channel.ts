import type { ReleaseErrorCode } from '../contracts.js';
import type { ManagedUsageProgress } from './managed-io.js';
import type { ScanFailureWitnessSnapshot } from './managed-scan-witness.js';
import type { ManagedPaths } from './managed-state-contracts.js';

export interface ScanRequest { readonly paths: ManagedPaths; readonly started: string }
export interface ScanUsage { readonly bytes: number; readonly freeBytes: number }
export type ScanProgress = Omit<ManagedUsageProgress, 'failureWitness'>;
type ScanObservation = { readonly progress: ScanProgress; readonly witness: ScanFailureWitnessSnapshot };
export type ScanReply =
  | (ScanObservation & { readonly type: 'progress' })
  | (ScanObservation & { readonly type: 'result'; readonly usage: ScanUsage })
  | (ScanObservation & { readonly type: 'failure'; readonly code: ReleaseErrorCode; readonly details: Readonly<Record<string, unknown>> });
