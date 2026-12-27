import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parse } from 'yaml';

import { assertBootstrapRun, bootstrapFilename, decodeBootstrapBundle } from '../../release/bootstrap-bundle.mjs';
import { publishIfNeeded } from '../../release/publish-if-needed.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const expected = { runId: '42', repository: 'example/libraries', commit: 'a'.repeat(40), branch: 'main' };
const run = { id: 42, run_attempt: 2, head_sha: expected.commit, head_branch: expected.branch,
  path: '.github/workflows/package-verification.yml', event: 'workflow_dispatch', status: 'completed',
  conclusion: 'success', repository: { full_name: expected.repository }, head_repository: { full_name: expected.repository } };
const targets = [{ name: '@example/file', version: '0.1.0-rc.0' }];
const item = { ...targets[0], data: Buffer.from('fixture').toString('base64'), sha256: digest('fixture') };
const bundle = { schemaVersion: 1, commit: expected.commit, repository: expected.repository,
  runId: expected.runId, attempt: '2', packages: [item] };

test('bootstrap only trusts a successful manual run on the exact main commit and repository', () => {
  assert.equal(assertBootstrapRun(run, expected), 'bootstrap-42-2.json');
  for (const update of [{ id: 9 }, { run_attempt: 0 }, { head_sha: 'different' }, { head_branch: 'dev' },
    { repository: {} }, { head_repository: { full_name: 'fork/libs' } }, { event: 'pull_request' },
    { path: '.github/workflows/ci.yml' }, { status: 'in_progress' }, { conclusion: 'failure' }]) {
    assert.throws(() => assertBootstrapRun({ ...run, ...update }, expected), /BOOTSTRAP_RUN_/u);
  }
  for (const id of ['../a', '1.1', '0', '01', '9007199254740992']) assert.throws(() => bootstrapFilename(id, 1));
});

test('bootstrap rejects a substituted artifact, an old attempt or a changed package before publication', () => {
  const decode = (update, override = {}) => {
    const bytes = Buffer.from(JSON.stringify({ ...bundle, ...update }));
    const artifact = { workflow_run: { id: run.id, head_sha: run.head_sha }, name: bootstrapFilename(42, 2),
      expired: false, size_in_bytes: bytes.length, digest: 'sha256:' + digest(bytes), ...override };
    return decodeBootstrapBundle(bytes, { artifact, run, targets });
  };
  assert.equal(decode({}).get(item.name).data.toString(), 'fixture');
  for (const override of [{ expired: true }, { workflow_run: {} }, { digest: '' }, { size_in_bytes: 1 },
    { name: bootstrapFilename(42, 1) }]) assert.throws(() => decode({}, override), /BOOTSTRAP_ARTIFACT_MISMATCH/u);
  for (const update of [{ attempt: '1' }, { commit: 'b' }, { runId: '2' }, { packages: [] }, { packages: [item, item] },
    { packages: [{ ...item, version: '0.1.0' }] }, { packages: [{ ...item, data: 'YQ==' }] }]) {
    assert.throws(() => decode(update), /BOOTSTRAP_/u);
  }
});

test('a downloaded bundle cannot replace the release gate for stable or ordinary next publishing', async () => {
  for (const options of [{}, { tag: 'next' }, { bootstrap: true, tag: 'latest' }, { bootstrap: true, tag: 'next' }]) {
    await assert.rejects(publishIfNeeded({ ...options, bootstrapRun: '42' }), /BOOTSTRAP_BUNDLE_FORBIDDEN/u);
  }
});

test('the cloud export and registry verification workflow is manual, read-only and separate from publishing', async () => {
  const source = await readFile(new URL('../../../.github/workflows/package-verification.yml', import.meta.url), 'utf8');
  const workflow = parse(source);
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const job = workflow.jobs.packages;
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(source, /secrets\.|npm publish|id-token|git push|changesets\/action/u);
  const step = job.steps.find(value => value.name === 'Verify and export first releases');
  assert.ok(step, 'bootstrap export step required');
  assert.equal(step.if, "inputs.operation == 'export-bootstrap'");
  assert.match(step.run, /pnpm check:full\s+pnpm check\s+pnpm run check:receipt\s+pnpm run release:bootstrap:export/u);
  const manifest = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.scripts['release:bootstrap:export'], 'node ./scripts/release/export-bootstrap.mjs');
  const upload = job.steps.find(value => value.uses === 'actions/upload-artifact@v7');
  assert.equal(upload.if, step.if);
  assert.equal(upload.with.archive, false);
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.equal(upload.with['retention-days'], 1);
  const select = job.steps.find(value => value.name === 'Select published main commit');
  assert.match(job.steps[0].run, /export-bootstrap\) test "\$GITHUB_SHA" = "\$EXPECTED_COMMIT"/u);
  assert.equal(select.if, "inputs.operation == 'bootstrap' || inputs.operation == 'stable'");
  assert.match(select.run, /git rev-list --first-parent .*grep -Fx "\$EXPECTED_COMMIT"\s+git switch --detach "\$EXPECTED_COMMIT"/u);
  const verify = job.steps.at(-1);
  assert.equal(verify.if, select.if);
  assert.match(verify.run, /^pnpm build\n[\s\S]*pnpm release:verify --mode "\$OPERATION" --sha "\$EXPECTED_COMMIT"/u);
});
