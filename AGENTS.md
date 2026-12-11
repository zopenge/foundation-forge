# Foundation Forge Agent Collaboration Rules

## Capability boundaries

- This repository accepts only domain-neutral capabilities that can be versioned independently and have at least two independent consumers.
- Dependencies among packages must form a directed acyclic graph and follow the documented dependency direction. Reverse dependencies and dependency cycles, whether direct or transitive, are strictly forbidden.
- Do not introduce AI agent, game, room, Lobby, matchmaking, business workflow, rendering, or product-specific storage semantics.
- Core contracts must not depend on Providers. Providers may depend on Core, but Providers must not depend on one another.
- Do not introduce implicit fallbacks, automatic runtime Provider selection, or third-party implementation types in public signatures.
- The public repository, published packages, and all supporting code, automation, configuration, tests, fixtures, documentation, and examples must remain consumer-neutral. They must never directly or indirectly depend on a higher-level application or record its name, internal types, repository coordinates or paths, product-specific rules, integration, migration or release history, or deployment topology. The dependency direction applies at build, test, CI, and runtime. Keep concrete consumer evidence in the consumer's repository or external coordination records. Preserve required third-party license text, copyright and attribution. References to general standards and domain-neutral third-party libraries and infrastructure are allowed.
- `index.ts` files and public entries may only aggregate exports or perform extremely thin assembly. Protocol parsing, I/O, and stateful workflows belong in files with explicit responsibilities.

## TypeScript and text

- Source code uses NodeNext/ESM. Relative imports and exports must include their `.js` runtime suffix.
- Do not use `as unknown as` double assertions or diagnostic suppression comments to hide contract problems.
- Runtime logic produces only structured errors and diagnostics. User-facing product copy belongs to the consuming application.
- New or revised code comments, architecture documents, and delivery notes default to Simplified Chinese and must be saved as UTF-8.
- The repository README and public package READMEs use English.

## Git 工作目录

- 默认在当前 Git 分支和现有工作目录中修改。只有用户明确要求创建或切换分支、创建 worktree 时，才执行对应操作；不得因技能默认流程、隔离习惯或并行执行而自行创建分支或 worktree。
- 发版源码和 Changeset 先在 `dev` 完成验证与提交，再通过 PR 合入 `main`。合并前核对 PR 的全部改动、Changesets 预演结果及受影响包，确认均在本次发布授权范围内。`main` 的源码和版本改动统一通过 PR 合入。

## Dependencies and releases

- 使用第三方依赖的正式发行版本和受支持的接口。禁止直接修改依赖源码或随包分发的文件，禁止在安装或构建时改写这些文件，也禁止分发修改后的副本。通过受支持的配置、文档明确的扩展接口或上游新版本解决兼容问题。
- Repository automation must be metadata- and convention-driven. Central scripts must not duplicate package names, public entries, dependency mappings, release order, versions, or repository coordinates when they can be derived from authoritative manifests, workspace configuration, Git metadata, or workflow configuration. Irreducible package-specific verification must live with the package and be discovered by convention.
- Pin dependencies to exact versions. Public packages declare only the direct dependencies required at runtime.
- Do not commit npm tokens, authenticated `.npmrc` files, lockfiles from other package managers, or locally packed artifacts.
- Agent-generated working plans are transient artifacts. Keep them in ignored temporary storage and never force-add `docs/superpowers/` or another tool-owned planning directory to the public documentation tree.
- Do not commit, push, create tags, or publish npm packages without explicit maintainer authorization.
- Every version change requires a Changeset. Publish release candidates to `next` and stable releases to `latest`.
- A push to `main` automatically triggers `.github/workflows/release.yml`. For normal stable releases, let Changesets create or update `Version Packages`; after that PR is merged, the resulting `main` push publishes automatically. Do not replace routine main-push release automation with local `release`, `npm publish`, or `release:request-next` commands.
- `release:bootstrap` is only for brand-new npm packages that are absent from the canonical registry and therefore cannot yet have Trusted Publishing configured. Confirm registry absence first; after the one-time bootstrap, return to the automatic `main` / `Version Packages` workflow.
- The main-push release workflow must report `FIRST_PUBLISH_REQUIRED` for packages absent from the canonical registry. This detection is read-only and must never introduce a long-lived npm token. Every non-bootstrap publish path must independently enforce the same state before packing or invoking npm publish.
- If the advisory registry probe cannot determine state, report `FIRST_PUBLISH_UNKNOWN` and continue the workflow; never weaken or bypass the authoritative non-bootstrap publish gate, which must re-check registry state and fail closed.

## Verification

- Use test-first development for features and defect fixes: observe the targeted test fail before implementing the smallest code that satisfies the contract.
- Run `pnpm check` before delivery. Lint must report zero errors and zero warnings, and tests must have no unhandled errors or asynchronous leaks.
- Verify that browser entries do not reference `node:*`, the `ws` server, or Node-only transports.
- Package verification must use real tarballs, and temporary files may exist only under the repository's ignored `tmp/` directory. Persistent release recovery evidence belongs under `state/`, outside temporary storage.
- 测试必须自包含，能够从干净 checkout 通过仓库规定的构建、打包和测试命令复现。固定 fixture、helper 和资源生成逻辑随仓库维护；禁止引用 ignored 临时诊断脚本，或依赖手工预置、历史运行遗留的输入。动态仓库、文件和进程资源由测试在自有运行目录创建并清理。标准步骤可现场生成构建产物和 tarball，但现有 `tmp/` 内容不能成为测试成功的前提；缓存缺失时必须能重新生成。
- After changing Chinese text, scan for U+FFFD, consecutive half-width question marks, and common mojibake patterns, then confirm the text is readable.
