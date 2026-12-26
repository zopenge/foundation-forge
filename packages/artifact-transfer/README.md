# `@openge/forge-artifact-transfer`

Bounded, backpressured SHA-256 transfers for asynchronous byte sources and sinks. The `/http` entry provides a browser-compatible HTTP Range source. The `/node` entry supports staged filesystem publication.

## HTTP Range source

Pass the expected file size, explicit limits, and a request function that sends the supplied Range header and respects the abort signal.

```ts
import { transferArtifactStream } from '@openge/forge-artifact-transfer';
import { createHttpRangeArtifactSource } from '@openge/forge-artifact-transfer/http';

const source = createHttpRangeArtifactSource({
  byteLength: expected.byteLength,
  segmentBytes: 1024 * 1024,
  maxConcurrentRequests: 4,
  maxBufferedBytes: 4 * 1024 * 1024,
  segmentSha256,
  request: ({ range, signal }) => fetch(url, {
    headers: { Range: range }, signal, credentials: 'omit', redirect: 'error',
  }),
});
await transferArtifactStream({ session, source, sink, expected, signal });
```

Each response must have status 206, an exact `Content-Range` including the total size, and the requested number of identity-encoded bytes. The source checks the actual byte count at EOF and any supplied segment digest before emitting the first byte of a segment. Pass the trusted file length and SHA-256 as `expected` when transferring the complete file.

The per-open window counts in-flight, completed and partially delivered segments. Output follows file order and the transfer's current chunk limit. The caller controls URLs, credentials, mirror choice, caching, retries and any separate full download.

## Resuming from a saved prefix

`byteLength` always means the full size. `startOffset` defaults to zero and may be any safe integer from zero through `byteLength`. With three bytes already stored, the next four bytes of a ten-byte file occupy positions 3 through 6.

```ts
import { assertHttpRangeResponse, createHttpRangeArtifactSource, planHttpRange }
  from '@openge/forge-artifact-transfer/http';

declare const url: URL;
const options = { byteLength: 10, startOffset: 3, segmentBytes: 4 };
const expectedETag = '"v1"';
const next = planHttpRange(options);
if (next) {
  const headers = new Headers({ 'Content-Range': 'bytes 3-6/10', 'Content-Length': '4', ETag: '"v1"' });
  assertHttpRangeResponse(next, { status: 206, headers }, expectedETag);
}

const suffix = createHttpRangeArtifactSource({
  ...options, expectedETag, maxConcurrentRequests: 1, maxBufferedBytes: 4,
  request: ({ range, signal }) => fetch(url, {
    headers: { Range: range, 'If-Range': expectedETag }, signal, credentials: 'omit', redirect: 'error',
  }),
});
```

`planHttpRange` returns `{ start: 3, end: 6, length: 4, totalBytes: 10, range: 'bytes=3-6' }` here. Use `end + 1` for the next offset after accepting the bytes. At EOF the plan is `undefined` and the source issues no request. Invalid bounds or a malformed expected ETag raise `INVALID_OPTIONS`.

`assertHttpRangeResponse` accepts a native `Response` or just `status` and a case-insensitive `headers.get(name)` returning a string or `null`. It verifies status 206 and the exact absolute interval and total. A visible `Content-Length` must equal `length` and a visible `Content-Encoding` must be `identity`. An optional `expectedETag` requires the exact quoted strong tag on every response. Expose `Content-Range` and any ETag and encoding headers to cross-origin browser clients. Mismatches raise `SOURCE_FAILED`. The assertion leaves the body untouched. Callers streaming directly own byte limits, EOF checks, early delivery, cancellation and cleanup. A 200 response requires a separate caller decision to restart.

The source above emits only the seven remaining bytes. Request indexes start at zero for each open. If supplied, `segmentSha256` must contain one SHA-256 hex digest for each range starting at `startOffset`, here bytes 3–6 and 7–9. A transfer receipt for this source covers only the suffix. Verify the assembled prefix and suffix against the trusted full size and SHA-256 before publishing the artifact.

See the [usage guide](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/artifacts/artifact-transfer.md) for limits, lifecycle, and recovery semantics.

Licensed under the Apache License 2.0.
