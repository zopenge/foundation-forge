# Foundation Forge

[![CI](https://github.com/zopenge/foundation-forge/actions/workflows/ci.yml/badge.svg)](https://github.com/zopenge/foundation-forge/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Provider-neutral TypeScript foundation libraries for reusable cross-platform capabilities, published as modular `@openge` packages.

## Documentation

- [Package guides in Chinese](docs/README.md) for package selection, examples and usage limits.
- [Architecture boundaries](docs/architecture/boundaries.md) for admission and dependency rules.
- [Validation](docs/maintenance/validation.md) and [releases](docs/maintenance/releases.md) for maintainers.

## Capability areas

| Area | What it provides | Documentation |
| --- | --- | --- |
| Networking | IPv4 loopback listeners, explicit Node HTTP(S) transport, Peer Network contracts, libp2p and WebSocket providers | [Guide](docs/packages/networking/README.md) |
| Concurrency | Bounded batches and keyed in-flight tasks with independent waiters | [Guide](docs/packages/concurrency/README.md) |
| Wallet authentication | Portable wallet challenges, EVM signature verification, and explicit browser connectors | [Guide](docs/packages/wallet-authentication/README.md) |
| Payment verification | Portable payment evidence and explicit EVM native-asset transfer verification | [Guide](docs/packages/payment-verification/README.md) |
| Data formats | Unique-key JSON parsing, deterministic serialization, bounded byte streams, and incremental text protocols | [Guide](docs/packages/data-formats/README.md) |
| Artifacts | Path safety, file snapshots, integrity, HTTP range transfers, TAR and ZIP archives, generated files, and configuration bundles | [Guide](docs/packages/artifacts/README.md) |
| Repository tooling | Git file discovery, tree comparisons, ancestry, context planning, text integrity, and deterministic source snapshots | [Guide](docs/packages/repository-tooling/README.md) |
| Workspace tooling | Neutral dependency graphs, pnpm discovery, checks, and CLI integration | [Guide](docs/packages/workspace-tooling/README.md) |
| Process execution | Process-control contracts/providers and bounded asynchronous command execution | [Guide](docs/packages/process-execution/README.md) |
| Release tooling | Read-only npm registry and tarball checks, Git integration releases, and Vercel production verification | [Guide](docs/packages/release-tooling/README.md) |

Install only the packages required by your application. Exact package names, public entrypoints, examples, and limitations are documented once in the linked package pages rather than duplicated here.

## Design principles

- Provider-neutral contracts stay independent from provider implementations.
- Providers are selected explicitly; runtime auto-detection and implicit fallbacks are not used.
- Public contracts use Foundation Forge types and do not expose provider implementation types.
- Runtime behavior returns structured errors and diagnostics rather than product-specific copy.
- Packages remain independently installable and avoid unrelated infrastructure dependencies.

## Scope

Foundation Forge owns reusable, domain-neutral capabilities.

It does not define AI agents, game rooms, matchmaking, business workflows, rendering engines, application databases, or product-specific file systems. Those concerns remain in their owning repositories.

A capability is promoted here only after at least two independent consumers share the same stable, domain-neutral contract. See [Architecture boundaries](docs/architecture/boundaries.md) for the complete admission rules.

## Development

Requirements:

- Node.js 22.14.0 or newer
- pnpm 10.33.2
- Git

```sh
pnpm install --frozen-lockfile
pnpm check:full
```

Run these commands in a normal terminal after cloning the repository. Development and release commands do not require Codex or files from a previous checkout. Build outputs, test fixtures, and validation caches are created by the repository commands when needed.

Run focused tests locally. Use `pnpm check` for quick feedback when a baseline is available. For complete validation, prefer [manual CI](docs/maintenance/ci.md) on the exact pushed commit with maintainer approval. If quick checks report `FULL_CHECK_REQUIRED`, use CI for that candidate or run `pnpm check:full` followed by `pnpm check` when a local baseline or release receipt is needed. See [validation modes](docs/maintenance/validation.md).

Before a release, maintainers [manually run CI](docs/maintenance/ci.md#手动-ci-验收) and verify the successful Linux and Windows jobs against the exact candidate commit. Release automation runs independently.

## Versioning and releases

Packages follow Semantic Versioning and use Changesets. Related package families may share fixed versions while unrelated packages evolve independently. Release candidates use the `next` npm dist-tag; stable releases use `latest`.

Pushing reviewed changes to `main` automatically triggers the Release workflow. With pending Changesets, it creates or updates the `Version Packages` pull request; merging that PR triggers the stable publish path automatically. The only manual publication exception is the one-time bootstrap required for a brand-new npm package before Trusted Publishing can be configured.

Published versions must complete the Trusted Publishing and clean-consumer verification process documented in the [release procedure](docs/maintenance/releases.md). Workspace packaging checks do not publish packages.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

See [SECURITY.md](SECURITY.md) for private vulnerability reporting guidance.

## License

Licensed under the [Apache License 2.0](LICENSE).
