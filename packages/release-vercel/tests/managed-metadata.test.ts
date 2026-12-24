import { appendFile, rename, symlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { readBoundedText } from '../src/node/managed-io.js';
import { assertMetadataPaths, inspectMetadataFile, metadataDigest } from '../src/node/managed-metadata.js';
import { managedBudgetFixture } from './helpers/managed-budget-fixture.js';

const race = vi.hoisted(() => ({ path: '', append: '' }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: async (...args: Parameters<typeof fs.open>) => {
    const handle = await fs.open(...args);
    if (args[0] === race.path) {
      const stat = handle.stat.bind(handle);
      handle.stat = (async (options: { bigint: true }) => {
        const result = await stat(options);
        await appendFile(race.path, race.append);
        return result;
      }) as typeof handle.stat;
    }
    return handle;
  } };
});

it('bounds small metadata reads by observed bytes and still detects growth after fstat', async () => {
  const f = await managedBudgetFixture(), path = f.paths.statePath;
  try {
    await writeFile(path, 'id');
    const allocated = vi.spyOn(Buffer, 'alloc');
    try {
      expect(await readBoundedText(path)).toBe('id');
      expect(allocated.mock.calls.some(([size]) => size >= 1_048_576)).toBe(false);
    } finally { allocated.mockRestore(); }
    race.path = path; race.append = '123456';
    expect(await readBoundedText(path, 8)).toBe('id123456');
    await expect(readBoundedText(path, 8)).rejects.toMatchObject({ code: 'SLOT_STATE', details: { reason: 'FILE_SIZE' } });
  } finally { race.path = ''; await f.dispose(); }
});

it('rechecks slot metadata identities and links even after a successful read', async () => {
  const f = await managedBudgetFixture(), path = f.paths.statePath;
  try {
    expect(await inspectMetadataFile(path)).toBeNull();
    await writeFile(path, 'state');
    const observed = await inspectMetadataFile(path);
    expect(observed?.sha256).toBe(metadataDigest('state'));
    if (!observed) throw new Error('missing identity');
    await assertMetadataPaths(f.paths);
    const prior = resolve(f.paths.slotRoot, 'prior');
    await rename(path, prior);
    await writeFile(path, 'state');
    await expect(readBoundedText(path, 5, observed)).rejects.toMatchObject({ code: 'SLOT_STATE', details: { reason: 'HISTORY_CONTENT_CHANGED' } });
    await symlink(f.root, f.paths.recoveryLockPath, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(assertMetadataPaths(f.paths)).rejects.toMatchObject({ code: 'SLOT_PATH', details: { reason: 'LINK_ANCESTOR' } });
  } finally { await f.dispose(); }
});
