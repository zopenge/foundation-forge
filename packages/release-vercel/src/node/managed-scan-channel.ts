import type { ReleaseErrorCode } from '../contracts.js';
import type { BigIntStats, BigIntStatsFs, Dirent, Stats } from 'node:fs';
import type { ScanFailureWitness, ScanFailureWitnessSnapshot } from './managed-scan-witness.js';
import type { ManagedPaths } from './managed-state-contracts.js';

type FilesystemResult<T> = T | Promise<T>;
export interface ManagedScanFilesystem {
  lstat(path: string): FilesystemResult<Stats>;
  lstat(path: string, options: { bigint: true }): FilesystemResult<BigIntStats>;
  readFileHint?(path: string): number | Stats;
  realpath(path: string): FilesystemResult<string>;
  readlink(path: string): FilesystemResult<string>;
  statfs(path: string, options: { bigint: true }): FilesystemResult<BigIntStatsFs>;
  opendir(path: string, options?: { bufferSize: number }): FilesystemResult<
    (AsyncIterable<Dirent> | Iterable<Dirent>) & { close(): FilesystemResult<void> }>;
}
export interface ManagedUsageProgress {
  failureWitness?: ScanFailureWitness;
  checkoutPayloadChanged?: boolean;
  entriesVisited: number;
  phase: 'path-guard' | 'scan' | 'root' | 'entry' | 'link' | 'directory-open' | 'directory-read' | 'anchor' | 'volume' | 'complete';
}
export interface ScanRequest { readonly paths: ManagedPaths; readonly started: string }
export interface ScanUsage { readonly bytes: number; readonly freeBytes: number }
export type ScanProgress = Omit<ManagedUsageProgress, 'failureWitness'>;
type ScanObservation = { readonly progress: ScanProgress; readonly witness: ScanFailureWitnessSnapshot };
export type ScanReply =
  | (ScanObservation & { readonly type: 'progress' })
  | (ScanObservation & { readonly type: 'result'; readonly usage: ScanUsage })
  | (ScanObservation & { readonly type: 'failure'; readonly code: ReleaseErrorCode; readonly details: Readonly<Record<string, unknown>> });
