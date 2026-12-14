# @openge/forge-npm-registry

Read public npm registry metadata, inspect an exact package version and verify the bytes of its tarball. This ESM package uses Web Fetch and streams. Supply the registry, Fetch implementation, package identity and trusted digest explicitly.

```ts
import {
  inspectNpmVersion, readNpmPackageMetadata, verifyNpmTarball,
  type NpmRegistryRequest, type NpmTarballVerification, type NpmVersionInspection,
} from '@openge/forge-npm-registry';

export async function verify(
  registry: string, name: string, version: string, expectedIntegrity: string, expectedBytes: number,
): Promise<NpmVersionInspection | NpmTarballVerification> {
  const request: NpmRegistryRequest = { registry, name, fetch, signal: AbortSignal.timeout(30_000) };
  const result = await readNpmPackageMetadata({ ...request, format: 'abbreviated' });
  const inspection = inspectNpmVersion({ result, version, expectedIntegrity });
  if (inspection.status !== 'integrity_match') return inspection;
  return verifyNpmTarball({
    ...request, version, expectedIntegrity, versionMetadata: inspection.versionMetadata,
    expectedBytes, maxBytes: 16 * 1024 * 1024,
  });
}
```

## Read metadata

`readNpmPackageMetadata` makes a single GET for the full document by default. Use `format: 'abbreviated'` to request npm's install document. Each call observes one response. The caller can compare separate observations during propagation. The default decoded metadata limit is 8 MiB. Override it with a positive safe integer `maxBytes`.

- `found` carries the registry base, name and metadata. The package identity, versions map and optional dist-tags are checked. Treat individual version records and additional fields as untrusted.
- `absent` requires a direct 404 for the requested package. It describes that registry view only.
- `unknown` includes a structured code and, when relevant, an HTTP status. Invalid input, other HTTP errors, redirects, invalid documents, interrupted reads and failed disposal never establish absence.

## Inspect a version

`inspectNpmVersion({ result, version, tag?, expectedIntegrity? })` performs no I/O. It preserves `absent` and `unknown`. For a visible package it returns the sorted `matchingTags` pointing to the version and, if the requested tag exists, its `tagVersion`.

| Status | Observation |
| --- | --- |
| `version_missing` | The version is missing and no tag points to it. |
| `tag_first` | At least one tag points to a missing version record. |
| `present` | A valid matching record exists and no expected digest was provided. |
| `integrity_match` | The record declares the expected digest. The archive is still unverified. |
| `conflict` | The record declares a different digest. |
| `unknown` | Input, identity, record, digest or tarball address validation failed. |

Tag evidence is independent of the integrity result. Compare `tagVersion` with the requested version when that tag matters.

## Verify a tarball

`verifyNpmTarball` checks the supplied version record again. Pass one canonical padded Base64 `sha512-` SRI value as `expectedIntegrity` from an independently trusted source. A digest obtained solely from the same registry can only establish consistency with that registry. Supply a positive safe integer `maxBytes` and optionally an exact positive `expectedBytes` within the budget. These sizes apply to the tarball bytes delivered by Fetch after HTTP content decoding.

The only accepted address is `<registry>/<name>/-/<unscoped-name>-<version>.tgz`, including the scope in `<name>` for scoped packages. The request uses a locally constructed URL. A metadata digest conflict stops before download. The verifier hashes chunks through EOF, rejects empty data and returns `verified` with the package identity, measured byte length and digest only after all checks pass. It does not unpack the archive, inspect its internal manifest or verify provenance.

Digest and exact length mismatches return `conflict` with `source` set to `metadata` or `tarball`. A budget overrun, missing archive, interrupted stream or other inconclusive result returns `unknown`. Failed stream cleanup can also set `cleanup: 'unverified'`.

## Request boundaries

Use a canonical HTTPS registry base with an optional path prefix. HTTP is limited to `127.0.0.1` and `[::1]`. Credentials, query strings, fragments, noncanonical paths and redirects are rejected. Names may include a scope. Use ASCII letters, digits, dots, underscores and hyphens with an alphanumeric first character in each component. Supply an exact three-part numeric version with optional prerelease or build identifiers.

The injected Fetch implementation must honor the request options, including omitted credentials, manual redirects and any supplied `AbortSignal`. The caller owns timeouts, retries, tag and version selection, release authorization and publication. The package does not read npm configuration or change registry state.
