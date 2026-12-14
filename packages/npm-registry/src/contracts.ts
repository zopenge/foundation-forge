export interface NpmRegistryRequest {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly registry: string;
  readonly name: string;
  readonly signal?: AbortSignal;
}

export interface ReadNpmPackageMetadataOptions extends NpmRegistryRequest {
  readonly format?: 'full' | 'abbreviated';
  readonly maxBytes?: number;
}

export type NpmRegistryErrorCode =
  | 'INVALID_INPUT' | 'INVALID_METADATA' | 'INVALID_TARBALL_URL'
  | 'REQUEST_FAILED' | 'REDIRECT' | 'HTTP_ERROR' | 'MISSING_BODY'
  | 'ABORTED' | 'LIMIT_EXCEEDED' | 'READ_FAILED' | 'CLEANUP_FAILED';

export interface NpmRegistryUnknown {
  readonly status: 'unknown';
  readonly code: NpmRegistryErrorCode;
  readonly httpStatus?: number;
  readonly cleanup?: 'unverified';
}

export interface NpmPackageMetadata {
  readonly name: string;
  readonly versions: Readonly<Record<string, unknown>>;
  readonly 'dist-tags'?: Readonly<Record<string, string>>;
}

export interface NpmVersionMetadata {
  readonly name: string;
  readonly version: string;
  readonly dist: {
    readonly integrity: string;
    readonly tarball: string;
  };
}

interface AbsentPackage {
  readonly status: 'absent';
  readonly name: string;
}

export type NpmPackageMetadataResult =
  | NpmRegistryUnknown
  | AbsentPackage
  | { readonly status: 'found'; readonly name: string; readonly registry: string; readonly metadata: NpmPackageMetadata };

export interface InspectNpmVersionOptions {
  readonly result: NpmPackageMetadataResult;
  readonly version: string;
  readonly tag?: string;
  readonly expectedIntegrity?: string;
}

interface TagEvidence {
  readonly matchingTags: readonly string[];
  readonly tagVersion?: string;
}

export type NpmVersionInspection =
  | NpmRegistryUnknown
  | AbsentPackage
  | (TagEvidence & { readonly status: 'version_missing' | 'tag_first' })
  | (TagEvidence & {
      readonly status: 'present' | 'integrity_match';
      readonly versionMetadata: NpmVersionMetadata;
    })
  | (TagEvidence & {
      readonly status: 'conflict';
      readonly code: 'INTEGRITY_MISMATCH';
      readonly versionMetadata: NpmVersionMetadata;
    });

export interface VerifyNpmTarballOptions extends NpmRegistryRequest {
  readonly version: string;
  readonly versionMetadata: NpmVersionMetadata;
  readonly expectedIntegrity: string;
  readonly expectedBytes?: number;
  readonly maxBytes: number;
}

export type NpmTarballVerification =
  | NpmRegistryUnknown
  | {
      readonly status: 'conflict';
      readonly source: 'metadata' | 'tarball';
      readonly code: 'INTEGRITY_MISMATCH';
      readonly integrity: string;
    }
  | {
      readonly status: 'conflict';
      readonly source: 'tarball';
      readonly code: 'LENGTH_MISMATCH';
      readonly cleanup?: 'unverified';
    }
  | {
      readonly status: 'verified';
      readonly name: string;
      readonly version: string;
      readonly integrity: string;
      readonly byteLength: number;
    };
