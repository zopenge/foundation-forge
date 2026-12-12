import { expect, it, vi } from 'vitest';
import { mkdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Execution } from '../src/node/execution.js';
import { freezeManagedSource } from '../src/node/source.js';
import { gitBlob } from '../src/node/git-stream.js';
import { assertManagementUntracked, openManagedSlot } from '../src/node/managed-paths.js';
import { createManagedSession } from '../src/node/managed-process.js';
import { git, managedFixture } from './helpers/managed-fixture.js';
import { publicationComponentSession } from './helpers/component-session.js';
import { installReadQueryComponentExecution } from './helpers/component-command-runtime.mjs';

it('prepares fixture-specific candidate files in one commit and retains the real remote baseline', async () => {
  const f = await managedFixture(({ config }) => ({ config: { ...config, acceptance: [] }, ignorePrebuiltOutput: true }));
  try {
    expect(git(f.cwd, 'rev-list', '--count', `${f.initial}..${f.sha}`)).toBe('1');
    expect(git(f.cwd, 'rev-parse', 'HEAD')).toBe(f.sha);
    expect(git(f.cwd, 'status', '--porcelain')).toBe('');
    expect(f.config.acceptance).toEqual([]);
    expect(JSON.parse(git(f.cwd, 'show', `${f.sha}:release.config.json`))).toEqual(f.config);
    expect(JSON.parse(git(f.cwd, 'show', `${f.initial}:release.config.json`)).acceptance).toHaveLength(1);
    expect(git(f.cwd, 'show', `${f.sha}:.gitignore`)).toContain('.vercel/');
    expect(git(f.cwd, 'show', `${f.initial}:.gitignore`)).not.toContain('.vercel/');
    expect(f.ref('dev')).toBe(f.initial);
    expect(f.ref('main')).toBe(f.initial);
  } finally { await f.dispose(); }
});

it.each(['session', 'worker', 'worker with read-only checkout status'])('keeps mutations, unknown Git commands and application commands managed in the %s component boundary', async mode => {
  const f = await managedFixture(); let release: (() => Promise<void>) | undefined;
  let restoreComponent: (() => void) | undefined;
  try {
    const source = await freezeManagedSource(f.cwd, 'release.config.json', f.execution), slot = await openManagedSlot(source, f.execution);
    release = slot.lock.release;
    const session = await createManagedSession(slot, 'publish'), calls: { kind: string; managed: boolean }[] = [];
    const checkoutStatus = ['status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z', '--untracked-files=all'];
    const inspectReadOnlyStatus = mode === 'worker with read-only checkout status';
    vi.spyOn(Execution.prototype, 'git').mockImplementation(async function (this: Execution, args) {
      calls.push({ kind: args[0] ?? '', managed: this === session.execution }); return 'fixture';
    });
    vi.spyOn(Execution.prototype, 'streamGit').mockImplementation(async function (this: Execution, args) {
      calls.push({ kind: args.join(' '), managed: this === session.execution });
    });
    const run = vi.spyOn(session.execution, 'run').mockResolvedValue('fixture');
    const component = mode === 'session' ? publicationComponentSession(session) : session;
    if (mode !== 'session') restoreComponent = installReadQueryComponentExecution(Execution, { readOnlyCheckoutStatus: inspectReadOnlyStatus });
    await component.execution.observeCheckout(async () => {
      for (const args of [['rev-parse', 'HEAD'], ['config', '--get', 'remote.origin.url'], ['push'], ['fetch'], ['config', 'user.name', 'fixture'], ['future-command']]) {
        await component.execution.git(args);
      }
      await component.execution.streamGit(['ls-tree', '-z', 'HEAD'], () => {});
      await component.execution.streamGit(checkoutStatus, () => {});
      await component.execution.streamGit(['status', '--porcelain'], () => {});
      await component.execution.streamGit(['future-stream'], () => {});
      await component.execution.run('check', { command: 'node' }, 'CHECK_FAILED');
    });
    expect(calls).toEqual([
      { kind: 'rev-parse', managed: false }, { kind: 'config', managed: false },
      { kind: 'push', managed: true }, { kind: 'fetch', managed: true },
      { kind: 'config', managed: true }, { kind: 'future-command', managed: true },
      { kind: 'ls-tree -z HEAD', managed: false },
      { kind: [...(inspectReadOnlyStatus ? ['--no-optional-locks'] : []), ...checkoutStatus].join(' '), managed: !inspectReadOnlyStatus },
      { kind: 'status --porcelain', managed: true }, { kind: 'future-stream', managed: true },
    ]);
    expect(run).toHaveBeenCalledOnce();
  } finally { restoreComponent?.(); vi.restoreAllMocks(); try { await release?.(); } finally { await f.dispose(); } }
});

it.runIf(process.platform === 'win32')('rechecks a fixture management path when the real Git index changes', async () => {
  const f = await managedFixture();
  let restore: (() => void) | undefined;
  try {
    const source = await freezeManagedSource(f.cwd, 'release.config.json', f.execution);
    const { git: gitMethod, observeCheckout } = Execution.prototype;
    const stream = vi.spyOn(Execution.prototype, 'streamGit');
    restore = installReadQueryComponentExecution(Execution, { fixtureManagementRoot: f.cwd, managementOnly: true });
    expect(Execution.prototype.git).toBe(gitMethod);
    expect(Execution.prototype.observeCheckout).toBe(observeCheckout);
    await assertManagementUntracked(source, f.execution);
    await assertManagementUntracked(source, f.execution);
    expect(stream).toHaveBeenCalledTimes(1);
    const owned = resolve(f.cwd, 'state/release-slot');
    await mkdir(owned, { recursive: true });
    await writeFile(resolve(owned, 'tracked.txt'), 'fixture');
    git(f.cwd, 'add', '-f', '--', 'state/release-slot/tracked.txt');
    await expect(assertManagementUntracked(source, f.execution)).rejects.toMatchObject({
      code: 'SLOT_PATH', details: { reason: 'TRACKED_MANAGEMENT_PATH' },
    });
    expect(stream).toHaveBeenCalledTimes(2);
  } finally { restore?.(); vi.restoreAllMocks(); await f.dispose(); }
});

it('limits checkout component execution to the selected fixture repository', async () => {
  const f = await managedFixture();
  const other = new Execution(f.remote, f.config, undefined, []);
  const checkout = new Execution(f.cwd, f.config, undefined, []);
  const queries = vi.spyOn(Execution.prototype, 'git');
  const observations = vi.spyOn(Execution.prototype, 'observeCheckout');
  const restore = installReadQueryComponentExecution(Execution, { checkoutComponentRoot: f.cwd });
  try {
    const root = await checkout.observeCheckout(() => checkout.git(['rev-parse', '--show-toplevel']));
    expect(resolve(root)).toBe(f.cwd);
    await expect(other.observeCheckout(() => other.git(['rev-parse', '--show-toplevel']))).rejects.toMatchObject({ code: 'GIT_FAILED' });
    expect(queries.mock.contexts[0]).not.toBe(checkout);
    expect(queries.mock.contexts[1]).toBe(other);
    expect(observations.mock.contexts).toEqual([other]);
  } finally { restore(); vi.restoreAllMocks(); await f.dispose(); }
});

it('reuses only explicitly scoped source identity reads until real fixture Git metadata changes', async () => {
  const f = await managedFixture();
  let other: Awaited<ReturnType<typeof managedFixture>> | undefined;
  let restore: (() => void) | undefined;
  try {
    other = await managedFixture();
    const observeCheckout = Execution.prototype.observeCheckout;
    const observed = vi.spyOn(Execution.prototype, 'git');
    const stream = vi.spyOn(Execution.prototype, 'streamGit');
    restore = installReadQueryComponentExecution(Execution, {
      fixtureManagementRoot: f.cwd, managementOnly: true, reuseSourceIdentity: true,
    });
    expect(Execution.prototype.observeCheckout).toBe(observeCheckout);
    const head = ['rev-parse', 'HEAD'], origin = ['config', '--get', 'remote.origin.url'];
    expect(await f.execution.git(head)).toBe(f.sha);
    expect(await f.execution.git(head)).toBe(f.sha);
    expect(await f.execution.git(origin)).toBe(f.remote);
    expect(await f.execution.git(origin)).toBe(f.remote);
    await f.execution.git(['diff', '--quiet', '--']);
    await f.execution.git(['diff', '--quiet', '--']);
    await other.execution.git(head);
    await other.execution.git(head);
    expect(observed.mock.calls.map(([args]) => args)).toEqual([head, origin, ['diff', '--quiet', '--'], ['diff', '--quiet', '--'], head, head]);

    const managementFiles = ['ls-files', '--cached', '--with-tree=HEAD', '-z', '--'];
    const literal = [...managementFiles, ':(literal)state'];
    const caseInsensitive = [...managementFiles, ':(icase,literal)state'];
    for (const args of [literal, caseInsensitive]) {
      await f.execution.streamGit(args, () => {});
      await f.execution.streamGit(args, () => {});
    }
    expect(stream.mock.calls.map(([args]) => args)).toEqual([literal, caseInsensitive]);

    await writeFile(resolve(f.cwd, 'source.txt'), 'new candidate\n');
    git(f.cwd, 'add', '--', 'source.txt');
    expect(await f.execution.git(head)).toBe(f.sha);
    expect(observed).toHaveBeenCalledTimes(7);
    await f.execution.streamGit(caseInsensitive, () => {});
    expect(stream).toHaveBeenCalledTimes(3);
    const next = f.commit();
    expect(await f.execution.git(head)).toBe(next);
    git(f.cwd, 'remote', 'set-url', 'origin', other.remote);
    expect(await f.execution.git(origin)).toBe(other.remote);
    expect(observed).toHaveBeenCalledTimes(9);
  } finally {
    restore?.(); vi.restoreAllMocks();
    await Promise.all([f.dispose(), other?.dispose()]);
  }
});

it('reuses exact fixture blob bytes until Git object storage or replacement refs change', async () => {
  const f = await managedFixture();
  let restore: (() => void) | undefined;
  try {
    const candidate = git(f.cwd, 'rev-parse', 'HEAD:source.txt');
    const initial = git(f.cwd, 'rev-parse', 'HEAD^:source.txt');
    const checkoutRoot = resolve(f.root, 'checkout');
    git(f.root, 'clone', '--no-hardlinks', '--branch', 'dev', '--', f.cwd, checkoutRoot);
    const checkout = new Execution(checkoutRoot, f.config, undefined, []);
    const queries = vi.spyOn(Execution.prototype, 'git');
    const stream = vi.spyOn(Execution.prototype, 'streamGit');
    restore = installReadQueryComponentExecution(Execution, {
      fixtureManagementRoot: f.cwd, fixtureCheckoutRoot: checkoutRoot, managementOnly: true, reuseSourceIdentity: true,
    });
    const committedPaths = [
      ['rev-parse', '--verify', '--quiet', `${f.sha}:release.config.json`],
      ['rev-parse', '--verify', `${f.sha}:.gitignore`],
    ];
    for (const args of committedPaths) {
      const oid = git(f.cwd, ...args);
      expect(await f.execution.git(args)).toBe(oid);
      expect(await f.execution.git(args)).toBe(oid);
    }
    expect(queries.mock.calls.map(([args]) => args)).toEqual(committedPaths);
    const origin = ['config', '--get', 'remote.origin.url'];
    const checkoutOrigin = git(checkoutRoot, ...origin);
    expect(checkoutOrigin).not.toBe(f.remote);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await f.execution.git(origin)).toBe(f.remote);
      expect(await checkout.git(origin)).toBe(checkoutOrigin);
    }
    expect(queries.mock.calls.map(([args]) => args)).toEqual([...committedPaths, origin, origin]);
    git(checkoutRoot, 'remote', 'set-url', 'origin', f.remote);
    expect(await checkout.git(origin)).toBe(f.remote);
    expect(await f.execution.git(origin)).toBe(f.remote);
    expect(queries).toHaveBeenCalledTimes(5);
    for (const oid of [candidate, initial, candidate, initial]) {
      expect((await gitBlob(f.execution, oid)).toString('utf8')).toBe(oid === candidate ? 'candidate\n' : 'initial\n');
    }
    expect(stream).toHaveBeenCalledTimes(2);

    const emptyObjects = resolve(f.root, 'empty-objects');
    await mkdir(emptyObjects);
    vi.stubEnv('GIT_OBJECT_DIRECTORY', emptyObjects);
    try {
      for (const args of committedPaths) await expect(f.execution.git(args)).rejects.toMatchObject({ code: 'GIT_FAILED' });
      await expect(gitBlob(f.execution, candidate)).rejects.toMatchObject({ code: 'GIT_FAILED' });
    }
    finally { vi.unstubAllEnvs(); }
    expect((await gitBlob(f.execution, candidate)).toString('utf8')).toBe('candidate\n');
    expect(stream).toHaveBeenCalledTimes(4);

    git(f.cwd, 'replace', candidate, initial);
    expect((await gitBlob(f.execution, candidate)).toString('utf8')).toBe('initial\n');
    expect(stream).toHaveBeenCalledTimes(5);
    git(f.cwd, 'pack-refs', '--all', '--no-prune');
    const looseReplacements = resolve(f.cwd, '.git/refs/replace');
    await unlink(resolve(looseReplacements, candidate));
    await rmdir(looseReplacements);
    expect((await gitBlob(f.execution, candidate)).toString('utf8')).toBe('initial\n');
    expect((await gitBlob(f.execution, candidate)).toString('utf8')).toBe('initial\n');
    expect(stream).toHaveBeenCalledTimes(7);
  } finally { restore?.(); vi.restoreAllMocks(); await f.dispose(); }
});
