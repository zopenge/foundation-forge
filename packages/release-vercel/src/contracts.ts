import type { NodeHttpTransportOptions } from '@openge/forge-http-transport';

export type ReleaseCommand = 'check' | 'publish' | 'status' | 'verify' | 'recover' | 'retire' | 'login';
export interface ReleaseCheck {
  readonly command: string;
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
}
export interface ReleaseCompletionConfig {
  readonly idempotent: true;
  readonly jobs: readonly ReleaseCheck[];
}
export type ReleaseCompletionStatus = 'not-started' | 'running' | 'failed' | 'unknown' | 'completed';
export interface ReleaseCompletionContext {
  readonly teamId: string; readonly projectId: string; readonly productionUrl: string; readonly candidateUrl: string;
  readonly sourceSha: string; readonly configSha256: string; readonly artifactSha256: string; readonly deploymentId: string;
  readonly versionUrl?: string;
}
export interface ReleaseCompletionJobResult {
  readonly index: number; readonly commandId?: string;
  readonly status: Exclude<ReleaseCompletionStatus, 'not-started'>;
  readonly startedAt: string; readonly finishedAt?: string; readonly durationMs?: number;
  readonly error?: ReleaseDiagnostic;
}
export interface ReleaseCompletionAttempt {
  readonly runId: string; readonly status: Exclude<ReleaseCompletionStatus, 'not-started'>;
  readonly startedAt: string; readonly finishedAt?: string; readonly durationMs?: number;
  readonly jobs: readonly ReleaseCompletionJobResult[];
  readonly error?: ReleaseDiagnostic;
}
export interface ReleaseCompletionState {
  readonly schemaVersion: 1; readonly publicationRunId: string; readonly context: ReleaseCompletionContext;
  readonly status: ReleaseCompletionStatus; readonly attempts: readonly ReleaseCompletionAttempt[];
}
export type ReleaseSource = { readonly mode: 'workspace' } | {
  readonly mode: 'managed-commit';
  readonly slotPath: string;
  readonly maxBytes: number;
  readonly minFreeBytes: number;
  readonly sampleIntervalMs: number;
  readonly observationTimeoutMs?: number;
  readonly install: { readonly packageManager: 'pnpm' };
  readonly prepare: readonly ReleaseCheck[];
};
export type ManagedSourceConfig = Extract<ReleaseSource, { mode: 'managed-commit' }>;
export interface VersionAliasConfig { readonly hostnameTemplate: string }
export interface PrebuiltDeliveryConfig {
  readonly mode: 'prebuilt';
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly concurrencyControl: { readonly mode: 'external-serialization'; readonly scope: string };
  readonly admission: readonly ReleaseCheck[];
  readonly versionAlias?: VersionAliasConfig;
}
export type ReleaseCloudEffect = 'not-attempted' | 'accepted' | 'unknown';
export interface PrebuiltVersionAliasState {
  readonly hostname: string;
  effect: ReleaseCloudEffect;
  verified: boolean;
}
export interface PrebuiltCandidateContext {
  readonly teamId: string; readonly projectId: string;
  readonly sourceSha: string; readonly configSha256: string; readonly artifactSha256: string;
  readonly deploymentId: string; readonly candidateUrl: string; readonly versionUrl: string;
  readonly versionAliasVerified: boolean;
}
export interface VersionAliasBinding {
  readonly alias: string; readonly projectId: string; readonly deploymentId: string;
  readonly routing: 'direct';
}
export interface VersionAliasAssignment {
  readonly alias: string; readonly uid: string; readonly oldDeploymentId?: string;
}
export interface VersionAliasTransport {
  read(hostname: string, signal: AbortSignal): Promise<VersionAliasBinding | undefined>;
  assign?(deploymentId: string, hostname: string, signal: AbortSignal): Promise<VersionAliasAssignment>;
}
export interface PrebuiltCreateRejection {
  readonly runId: string;
  readonly teamId: string;
  readonly projectId: string;
  readonly productionDeploymentId: string;
  readonly sourceSha: string;
  readonly configSha256: string;
  readonly artifactSha256: string;
  readonly status: 429;
  readonly requestId: string;
  readonly retryAfterSeconds?: number;
}
export interface PrebuiltReleaseState {
  readonly sourceSha: string;
  readonly configSha256: string;
  readonly artifactSha256: string;
  readonly fileCount: number;
  readonly byteLength: number;
  createEffect: ReleaseCloudEffect | 'rejected';
  readonly createRejection?: PrebuiltCreateRejection;
  promoteEffect: ReleaseCloudEffect;
  deploymentId?: string;
  deploymentUrl?: string;
  acceptanceVerified: boolean;
  promotionVerified: boolean;
  readonly stagedPredecessorId?: string;
  versionAlias?: PrebuiltVersionAliasState;
}
export const releaseStages = ['source', 'admission', 'checkout', 'install', 'prepare', 'checks', 'artifact', 'version-alias',
  'promote', 'push-dev', 'push-main', 'deployment', 'acceptance', 'completion', 'recover', 'retire', 'complete', 'failed'] as const;
export type ReleaseStage = typeof releaseStages[number];
export interface ReleaseTimingObservation {
  readonly observations: number;
  readonly durationMs: number;
}
export interface ReleaseTiming {
  readonly elapsedMs: number;
  readonly stages: readonly { readonly stage: ReleaseStage | 'finalize'; readonly durationMs: number }[];
  readonly disk: ReleaseTimingObservation;
  readonly artifact: ReleaseTimingObservation;
  readonly provider: ReleaseTimingObservation;
  readonly journal: ReleaseTimingObservation;
}
export interface ReleaseBudget {
  readonly sampleCount: number;
  readonly maxObservedBytes: number;
  readonly minObservedFreeBytes: number;
  readonly maxObservationGapMs: number;
  readonly observationsComplete: boolean;
}
export interface ReleaseConfig {
  readonly schemaVersion: 2;
  readonly source: ReleaseSource;
  readonly delivery?: PrebuiltDeliveryConfig;
  readonly completion?: ReleaseCompletionConfig;
  readonly git: { readonly remote: string; readonly repository: string; readonly developmentBranch: string; readonly releaseBranch: string };
  readonly vercel: { readonly teamId: string; readonly projectId: string; readonly productionUrl: string };
  readonly checks: readonly ReleaseCheck[];
  readonly acceptance: readonly ReleaseCheck[];
  readonly buildInfo: { readonly path: string; readonly revisionField: string };
  readonly limits: { readonly commandMs: number; readonly deploymentMs: number; readonly pollMs: number; readonly requestMs: number; readonly maxOutputBytes: number };
}
export const releaseErrorCodes = [
  'ARGUMENT_INVALID', 'CONFIG_INVALID', 'CONFIG_READ', 'GIT_FAILED', 'GIT_DIRTY', 'GIT_BRANCH', 'GIT_REPOSITORY',
  'GIT_DIVERGED', 'CANDIDATE_CHANGED', 'CHECK_FAILED', 'ACCEPTANCE_FAILED', 'COMMAND_TIMEOUT', 'COMMAND_FAILED',
  'CANCELLED', 'LOCKED', 'LOCK_OWNERSHIP', 'AUTH_REQUIRED', 'VERCEL_API', 'DEPLOYMENT_SOURCE', 'DEPLOYMENT_FAILED',
  'DEPLOYMENT_TIMEOUT', 'DEPLOYMENT_MISSING', 'ALIAS_MISMATCH', 'BUILD_REVISION', 'BUILD_INFO', 'IO_FAILED',
  'SOURCE_UNSUPPORTED', 'SOURCE_CHANGED', 'SLOT_PATH', 'SLOT_FOREIGN', 'SLOT_STATE', 'SLOT_NOT_FAST_FORWARD',
  'BUDGET_EXCEEDED', 'BUDGET_UNKNOWN', 'PROCESS_STATE_UNKNOWN', 'RECOVERY_REQUIRED', 'RECEIPT_SHA_MISMATCH',
  'ARTIFACT_INVALID', 'ARTIFACT_CHANGED', 'ADMISSION_FAILED',
  'VERSION_ALIAS_CONFLICT', 'COMPLETION_FAILED',
] as const;
export type ReleaseErrorCode = typeof releaseErrorCodes[number];
export interface ReleaseDiagnostic { readonly code: ReleaseErrorCode; readonly details: Readonly<Record<string, unknown>> }
export interface ReleaseDeployment { readonly id: string; readonly sha: string; readonly projectId: string; readonly state: string; readonly url: string }
export interface ReleaseStep {
  readonly name: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly truncated?: boolean;
  readonly exitCode?: number | null;
}
export type ReleasePushEffect = 'not-attempted' | 'pushed' | 'already-current' | 'unknown' | 'not-current';
export type ReleaseRefRelation = 'candidate' | 'before' | 'superseded' | 'diverged' | 'unknown';
export interface ReleaseRecoveryObservation {
  readonly owner: 'inactive' | 'active' | 'unknown';
  readonly processes: 'closed' | 'running' | 'unknown';
  readonly observedAt: string;
  readonly developmentRef?: { readonly sha: string; readonly relation: ReleaseRefRelation };
  readonly releaseRef?: { readonly sha: string; readonly relation: ReleaseRefRelation };
}
export interface ReleaseReport {
  readonly schemaVersion: 2;
  readonly command: ReleaseCommand;
  readonly ok: boolean;
  readonly candidateSha?: string;
  readonly configSha256?: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly steps: readonly ReleaseStep[];
  readonly effects: { developmentPush: ReleasePushEffect; releasePush: ReleasePushEffect;
    deploymentCreate?: PrebuiltReleaseState['createEffect']; deploymentPromote?: ReleaseCloudEffect; versionAliasAssign?: ReleaseCloudEffect };
  readonly prebuilt?: PrebuiltReleaseState;
  /** Status found a successful, archived preparation for this candidate. */
  readonly preparedPrebuilt?: true;
  readonly completion?: ReleaseCompletionState;
  readonly candidateContext?: PrebuiltCandidateContext;
  readonly deployment?: ReleaseDeployment;
  readonly error?: ReleaseDiagnostic;
  readonly recovery?: { readonly candidateSha: string; readonly nextCommand: string; readonly reportPath: string; readonly reportExists?: boolean; readonly observation?: ReleaseRecoveryObservation; readonly checkoutDiscarded?: true };
  readonly retirement?: {
    readonly status: 'prepared' | 'retired';
    readonly historicalVerification: 'unknown';
    readonly origin?: 'recorded-run-host';
    readonly cessation?: 'recorded-stopped-scopes' | 'recorded-empty-unstarted-scope' | 'recorded-empty-drained-scope' | 'observed-windows-job-owner-exit';
    readonly archivePath?: string;
  };
  readonly runId?: string;
  readonly sourceRoot?: string;
  readonly executionRoot?: string;
  readonly slotId?: string;
  readonly configPath?: string;
  readonly stage?: ReleaseStage;
  readonly timing?: ReleaseTiming;
  readonly budget?: ReleaseBudget;
  readonly processes?: { readonly status: 'closed' | 'unknown' | 'running'; readonly knownCount: number };
}
export interface ReleaseTransport {
  api(path: string, signal: AbortSignal): Promise<unknown>;
  buildInfo(url: string, signal: AbortSignal): Promise<unknown>;
  promote?(deploymentId: string, signal: AbortSignal): Promise<void>;
  readonly versionAlias?: VersionAliasTransport;
}
export type PrebuiltMarkerCandidate = Pick<PrebuiltCandidateContext, 'teamId' | 'projectId' | 'deploymentId'> & { readonly origin: string };
export interface CandidateMarkerAuth {
  readonly origin: string;
  readonly headers: Readonly<Partial<Record<'x-vercel-trusted-oidc-idp-token' | 'x-vercel-protection-bypass' | 'cookie', string>>>;
}
export type ResolveCandidateMarkerAuth = (candidate: PrebuiltMarkerCandidate, signal: AbortSignal) =>
  CandidateMarkerAuth | undefined | Promise<CandidateMarkerAuth | undefined>;
export interface PrebuiltResumeBinding {
  readonly runId: string;
  readonly sha: string;
  readonly configSha256: string;
  readonly artifactSha256: string;
  readonly deploymentId: string;
}
/** 由调用方从可信发布记录和产物存储读取。接续时重新封存产物并验证远端部署。 */
export interface PreparedPrebuiltInput {
  readonly candidate: PrebuiltReleaseState;
  readonly restoreOutput: (outputDirectory: string, signal?: AbortSignal) => Promise<void>;
}
export interface RunReleaseOptions {
  readonly command: ReleaseCommand;
  readonly cwd: string;
  readonly config?: ReleaseConfig;
  readonly configPath?: string;
  readonly sha?: string;
  readonly retryCompletion?: boolean;
  readonly runId?: string;
  readonly discardCheckout?: boolean;
  readonly signal?: AbortSignal;
  readonly transport?: ReleaseTransport;
  readonly buildInfoHttp?: NodeHttpTransportOptions;
  readonly vercelApiHttp?: NodeHttpTransportOptions;
  /** Upload and verify a protected candidate without accepting or promoting it. */
  readonly stagePrebuilt?: boolean;
  readonly resumePrebuilt?: PrebuiltResumeBinding;
  readonly preparedPrebuilt?: PreparedPrebuiltInput;
  readonly candidateMarkerAuth?: ResolveCandidateMarkerAuth;
  readonly onLoginOutput?: (text: string) => void;
}
