import { fileURLToPath } from 'node:url';
import { runBootstrapRelease } from './release-bootstrap.mjs';
import { loadReleasePolicy } from './release-policy.mjs';
import { withReleaseLock } from './release-report.mjs';
import { redactKnownTokens } from './release-redaction.mjs';
import { discoverWorkspacePackageModel } from '../packages/workspace-packages.mjs';
import { parseReleaseAuthenticationArguments } from './release-authentication.mjs';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
try {
  const { authMode, args } = parseReleaseAuthenticationArguments(process.argv.slice(2));
  const bootstrapRun = args[0] === '--from-run' ? args[1] : undefined;
  if (args.length && (args.length !== 2 || !/^[1-9][0-9]*$/u.test(bootstrapRun ?? ''))) {
    throw new Error('expected --from-run <GitHub run ID>');
  }
  const [policy, model] = await Promise.all([
    loadReleasePolicy(repositoryRoot),
    discoverWorkspacePackageModel({ repositoryRoot }),
  ]);
  await withReleaseLock(repositoryRoot, () => runBootstrapRelease({ model, policy, authMode, bootstrapRun }));
} catch (error) {
  process.stderr.write(`${redactKnownTokens(error?.message ?? String(error))}\n`);
  process.exitCode = 1;
}
