import { link, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createLinuxDurableArtifactFilesystem, createWindowsNtfsDurableArtifactFilesystem } from '../src/node.js';
import { fixture } from './fixtures.js';

const filesystem = () => process.platform === 'win32' ? createWindowsNtfsDurableArtifactFilesystem() : createLinuxDurableArtifactFilesystem();
const bytes = (text: string) => new TextEncoder().encode(text);

test('reveals only sealed bytes and promotes the stage after an independent reopen', async () => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    const stage = await io.openStagedArtifact(root, 'incoming/one.partial', { mode: 'exclusive' });
    const first = bytes('first');
    const writing = stage.write(first); first.fill(0); await writing;
    await stage.write(bytes('second'));
    await expect(readFile(join(root, 'incoming/one.partial'))).rejects.toMatchObject({ code: 'ENOENT' });
    await stage.seal();
    expect(await readFile(join(root, 'incoming/one.partial'), 'utf8')).toBe('firstsecond');
    await expect(readFile(join(root, 'ready/one.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
    const reopened = await filesystem();
    await reopened.promoteStagedArtifact(root, 'incoming/one.partial', 'ready/one.bin', { mode: 'exclusive' });
    expect(await readFile(join(root, 'ready/one.bin'), 'utf8')).toBe('firstsecond');
    expect(await readdir(join(root, 'incoming'))).toEqual([]);
  } finally { await cleanup(); }
});

test('discard drains accepted writes and preserves unrelated published content', async () => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    await writeFile(join(root, 'value'), 'original');
    const stage = await io.openStagedArtifact(root, 'value', { mode: 'replace' });
    const write = stage.write(bytes('changed')), discard = stage.discard();
    await Promise.all([write, discard, stage.discard()]);
    expect(await readdir(root)).toEqual(['value']);
    expect(await readFile(join(root, 'value'), 'utf8')).toBe('original');
    await expect(stage.seal()).rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_INVALID_OPTIONS' });
  } finally { await cleanup(); }
});

test('refuses an occupied exclusive promotion, retaining the verified stage for recovery', async () => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    const stage = await io.openStagedArtifact(root, 'one.stage', { mode: 'exclusive' });
    await stage.write(bytes('verified')); await stage.seal();
    await writeFile(join(root, 'one.bin'), 'other');
    await expect(io.promoteStagedArtifact(root, 'one.stage', 'one.bin', { mode: 'exclusive' }))
      .rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_DESTINATION_OCCUPIED' });
    expect(await readFile(join(root, 'one.bin'), 'utf8')).toBe('other');
    expect(await readFile(join(root, 'one.stage'), 'utf8')).toBe('verified');
    await io.promoteStagedArtifact(root, 'one.stage', 'one.bin', { mode: 'replace' });
    expect(await readFile(join(root, 'one.bin'), 'utf8')).toBe('verified');
  } finally { await cleanup(); }
});

test('accepts one chunk at a time and waits for the accepted write before sealing once', async () => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    const writer = await io.openStagedArtifact(root, 'sealed', { mode: 'exclusive' });
    const writing = writer.write(bytes('accepted'));
    await expect(writer.write(bytes('overlapping'))).rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_INVALID_OPTIONS' });
    const finalChunk = bytes(' last');
    await writing;
    const lastWrite = writer.write(finalChunk);
    const sealed = writer.seal();
    finalChunk.fill(0);
    await expect(writer.write(bytes('late'))).rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_INVALID_OPTIONS' });
    await expect(writer.discard()).rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_INVALID_OPTIONS' });
    await Promise.all([sealed, writer.seal(), lastWrite]);
    expect(await readFile(join(root, 'sealed'), 'utf8')).toBe('accepted last');
    expect(await readdir(root)).toEqual(['sealed']);
  } finally { await cleanup(); }
});

test('keeps the winner when two private writers seal the same exclusive stage', async () => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    const first = await io.openStagedArtifact(root, 'winner', { mode: 'exclusive' });
    const second = await io.openStagedArtifact(root, 'winner', { mode: 'exclusive' });
    await Promise.all([first.write(bytes('a')), second.write(bytes('b'))]);
    const outcomes = await Promise.allSettled([first.seal(), second.seal()]);
    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find(outcome => outcome.status === 'rejected')).toMatchObject({
      reason: { code: 'GENERATED_ARTIFACT_DESTINATION_OCCUPIED', details: { publication: 'not-published' } },
    });
    expect(await readFile(join(root, 'winner'), 'utf8')).toBe(outcomes[0]?.status === 'fulfilled' ? 'a' : 'b');
    expect(await readdir(root)).toEqual(['winner']);
  } finally { await cleanup(); }
});

test('refuses identical or aliased replacement names and rejects symlinks on both sides', async () => {
  const { root, cleanup } = await fixture(), outside = await fixture();
  try {
    const io = await filesystem();
    const writer = await io.openStagedArtifact(root, 'sealed', { mode: 'exclusive' });
    await writer.seal();
    await link(join(root, 'sealed'), join(root, 'other-name'));
    for (const name of ['sealed', 'other-name']) {
      await expect(io.promoteStagedArtifact(root, 'sealed', name, { mode: 'replace' }))
        .rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_PATH_CONFLICT', details: { publication: 'not-published' } });
    }
    await symlink(outside.root, join(root, 'alias'), 'junction');
    await writeFile(join(outside.root, 'value'), 'untouched');
    for (const [source, target] of [['sealed', 'alias/value'], ['alias/value', 'new']] as const) {
      await expect(io.promoteStagedArtifact(root, source, target, { mode: 'replace' }))
        .rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_SYMLINK_REJECTED' });
    }
    await expect(io.openStagedArtifact(root, 'alias/value', { mode: 'replace' }))
      .rejects.toMatchObject({ code: 'GENERATED_ARTIFACT_SYMLINK_REJECTED' });
    expect(await readFile(join(outside.root, 'value'), 'utf8')).toBe('untouched');
    expect(await readFile(join(root, 'sealed'))).toHaveLength(0);
    expect((await readdir(root)).sort()).toEqual(['alias', 'other-name', 'sealed']);
  } finally { await cleanup(); await outside.cleanup(); }
});

test.each(['seal', 'discard'] as const)('does not consume or unlink a substituted private file on %s', async finish => {
  const { root, cleanup } = await fixture();
  try {
    const io = await filesystem();
    const writer = await io.openStagedArtifact(root, 'stage', { mode: 'exclusive' });
    await writer.write(bytes('mine'));
    const [pending] = await readdir(root);
    if (pending === undefined) throw new Error('missing private staging file');
    const original = join(root, pending);
    await rename(original, join(root, 'moved'));
    await writeFile(original, 'replacement');
    await expect(writer[finish]()).rejects.toMatchObject({ details: { publication: 'not-published' } });
    expect(await readFile(original, 'utf8')).toBe('replacement');
    expect(await readFile(join(root, 'moved'), 'utf8')).toBe('mine');
    await expect(readFile(join(root, 'stage'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await cleanup(); }
});
