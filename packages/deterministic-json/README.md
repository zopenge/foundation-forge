# `@openge/forge-deterministic-json`

Strict JSON parsing and validation, deterministic formatting, and RFC 8785 canonical strings and UTF-8 bytes.

Use `parseJsonWithUniqueKeys` on the original text to reject duplicate keys before a later value can overwrite an earlier one.

```ts
import { parseJsonWithUniqueKeys } from '@openge/forge-deterministic-json';

const data = parseJsonWithUniqueKeys('{"url":"https://example.invalid/"}', { maxDepth: 16 });
```

The default nesting limit is 64 open arrays or objects. Names are compared within each object after decoding JSON escapes. Invalid syntax, non-finite numbers, duplicate keys and excessive depth throw `DeterministicJsonError`. Limit input bytes before decoding and validate the resulting value against your own schema.

Complete usage, examples, rejection rules, and package relationships are maintained in the [中文使用文档](https://github.com/zopenge/foundation-forge/blob/main/docs/packages/data-formats/deterministic-json.md).

For repository-wide capability discovery, see the [Foundation Forge documentation](https://github.com/zopenge/foundation-forge/blob/main/docs/README.md).

Licensed under the Apache License 2.0.
