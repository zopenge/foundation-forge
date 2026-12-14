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

Each response must have status 206, an exact `Content-Range` including the total size, and the requested number of identity-encoded bytes. A cross-origin server must expose `Content-Range` to the browser. The optional `segmentSha256` array supplies one SHA-256 hex digest per segment in file order. Pass the trusted file length and SHA-256 as `expected` to verify the complete file before commit.

The per-open window counts in-flight, completed and partially delivered segments. Output follows file order and the transfer's current chunk limit. The caller controls URLs, credentials, mirror choice, caching, retries and any separate full download.

See the [usage guide](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/artifacts/artifact-transfer.md) for limits, lifecycle, and recovery semantics.

Licensed under the Apache License 2.0.
