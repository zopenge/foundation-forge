import type { ArtifactPublicationTarget, ArtifactTransportClosure } from '@openge/forge-artifact-publish';

export type PagesErrorCode =
  | 'INPUT_INVALID' | 'ASSET_LIMIT' | 'ASSET_KEY_CONFLICT' | 'ASSET_PATH_INVALID'
  | 'DIRECT_UPLOAD_REQUIRED' | 'BRANCH_MISMATCH' | 'DEPLOYMENT_MISMATCH' | 'DEPLOYMENT_AMBIGUOUS'
  | 'INVENTORY_INCOMPLETE' | 'CREATE_ALREADY_ATTEMPTED' | 'REQUEST_LIMIT' | 'SESSION_CLOSED'
  | 'TRANSPORT_INVALID' | 'REQUEST_UNCONFIRMED' | 'REDIRECT_REFUSED' | 'RESPONSE_INVALID'
  | 'RESPONSE_LIMIT' | 'QUOTA_PAUSED';

export class PagesError extends Error {
  constructor(readonly code: PagesErrorCode, readonly status?: number, cause?: unknown) {
    super(code, cause === undefined ? undefined : { cause });
    this.name = 'PagesError';
  }
}

export interface PagesLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly maxBatchBytes: number;
  readonly maxResponseBytes: number;
  readonly maxManifestBytes: number;
  readonly maxHeaderBytes: number;
  readonly maxObservationPages: number;
  readonly maxRequests: number;
  readonly requestTimeoutMilliseconds: number;
}

export interface PagesOwnedTransport {
  readonly fetch: typeof fetch;
  close(): Promise<ArtifactTransportClosure>;
}

export interface PagesSessionOptions {
  readonly accountId: string;
  readonly projectName: string;
  readonly token: string;
  readonly apiOrigin?: string;
  readonly allowLoopback?: boolean;
  readonly apiVersion?: string;
  readonly limits: PagesLimits;
  readonly signal?: AbortSignal;
  createTransport(input: { readonly signal: AbortSignal }): PagesOwnedTransport | Promise<PagesOwnedTransport>;
  beforeRequest?(signal: AbortSignal): void | Promise<void>;
  authorize?(): void | Promise<void>;
  afterResponse?(signal: AbortSignal): void | Promise<void>;
  onFailure?(error: PagesError): void | Promise<void>;
}

export interface PagesAssetSource {
  readonly path: string;
  readonly contentType: string;
  readonly byteLength: number;
  readonly sha256: string;
  read(signal: AbortSignal): Promise<Uint8Array>;
}

export interface PagesPreparedAsset {
  readonly key: string;
  readonly byteLength: number;
}

export type PagesDeploymentIdentity =
  | { readonly environment: 'production'; readonly publicationId: string }
  | { readonly environment: 'preview'; readonly publicationId: string; readonly branch: string };

export interface PagesDeploymentSubmission {
  readonly identity: PagesDeploymentIdentity;
  readonly manifest: string;
  readonly headers: Uint8Array;
}

export interface PagesDeployment {
  readonly state: 'pending' | 'succeeded' | 'failed';
  readonly id: string;
  readonly origin: string;
}

export type PagesDeploymentObservation = PagesDeployment
  | { readonly state: 'absent' }
  | { readonly state: 'pending'; readonly id: string; readonly origin?: never };

export interface PagesProject {
  readonly name: string;
  readonly productionBranch: string;
  readonly subdomain: string;
}

export interface PagesSession {
  readonly target: ArtifactPublicationTarget & { readonly provider: 'cloudflare-pages' };
  readonly requestCount: number;
  project(signal?: AbortSignal): Promise<PagesProject>;
  uploadAsset(asset: PagesPreparedAsset, signal?: AbortSignal): Promise<void>;
  uploadAssets(files: readonly PagesAssetSource[], signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
  checkAsset(key: string, signal?: AbortSignal): Promise<'present' | 'absent'>;
  submitDeployment(submission: PagesDeploymentSubmission, signal?: AbortSignal): Promise<string>;
  observeDeployment(identity: PagesDeploymentIdentity, reference?: string, signal?: AbortSignal): Promise<PagesDeploymentObservation>;
  close(options: { readonly timeoutMilliseconds: number }): Promise<ArtifactTransportClosure>;
}
