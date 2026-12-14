# @openge/forge-byte-stream

Collect bounded bytes or process chunks incrementally from a Web `ReadableStream`, an `AsyncIterable`, or a custom `ByteSource`. The package exports one ESM entry and works without Node-specific APIs or runtime dependencies.

```ts
import { collectBytes, fromReadableStream } from '@openge/forge-byte-stream';

const stream = new ReadableStream<Uint8Array>({
  start(controller) {
    controller.enqueue(Uint8Array.of(1, 2, 3));
    controller.close();
  },
});
const bytes = await collectBytes(fromReadableStream(stream), { maxBytes: 64, expectedBytes: 3 });
```

For an HTTP body, pass the request signal to the reader. Inspect both closure and lock release on failure.

```ts
import { ByteStreamError, collectBytes, fromReadableStream } from '@openge/forge-byte-stream';

async function readBody(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  try {
    return await collectBytes(fromReadableStream(body), { maxBytes: 1024 * 1024, signal });
  } catch (error) {
    if (!(error instanceof ByteStreamError)) throw error;
    return { code: error.code, cleanup: error.cleanup };
  }
}
```

- Pass a nonnegative safe integer as `maxBytes`. Optionally pass `expectedBytes` when the exact decoded length is known. It must also be a nonnegative safe integer and may not exceed the budget. A wire length header can describe encoded bytes. At the limit, reads continue until EOF or the first excess byte.
- `collectBytes` returns an independent `Uint8Array` view. A known length needs one destination buffer. For an unknown length the first nonempty chunk triggers allocation, and capacity grows geometrically up to the budget. A growth step briefly holds both destination buffers. The budget applies to accepted bytes and destination capacity. The source separately owns input allocation and buffering. Use the returned view rather than its full backing buffer.
- `consumeBytes(source, options, onChunk)` returns the number of bytes received. It invokes a synchronous callback for each accepted nonempty chunk. A callback borrows each view only for that call. Copy any bytes you need to retain. Earlier callbacks can run before a later failure.
- A `ByteSource` acquires its `ByteReader` lazily. The reader supplies `read` and may supply `cancel` and synchronous `release`. A source can be single-use, depending on the reader and transport it wraps. A valid `AbortSignal` interrupts a pending read. A premature exit requests cancellation once, releases the reader independently, and waits up to one second for cancellation confirmation.
- `ByteStreamError.code` identifies invalid options, a budget overrun, early EOF, excess expected length, abort, read failure, callback failure, or release failure. `cause` preserves the underlying error where available. Once a reader has been acquired, `cleanup` records whether cancellation was requested and the close and release outcomes. EOF is reported separately. Successful Web cancellation confirms stream closure, and an iterator's successful `return` confirms iterator termination. A timeout, rejection, or lack of confirmation leaves closure unverified.
- `closeByteSource(source, reason?)` acquires and cleans up the reader without reading and returns those outcomes. Use this when disposing of an unused source. The caller owns transport policy, decoding, validation, and product errors.
