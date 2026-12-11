import type { ArtifactOperationObserver } from '@openge/forge-artifact-publish';
import { createPagesSession, pagesTarget } from '@openge/forge-artifact-publish-cloudflare-pages';
import type { PagesSessionOptions } from '@openge/forge-artifact-publish-cloudflare-pages';

export function isolatedObserver(options: PagesSessionOptions, publicationId: string, configurationSha256: string): ArtifactOperationObserver {
  const session = createPagesSession(options);
  return {
    target: pagesTarget(options),
    capability: 'deployment-create',
    configurationSha256,
    close: session.close,
    async observe(binding, reference, context) {
      const result = await session.observeDeployment({ environment: 'production', publicationId }, reference, context.signal);
      return 'id' in result ? { state: result.state, reference: result.id, fingerprint: binding.fingerprint }
        : { state: 'unknown', fingerprint: binding.fingerprint };
    },
  };
}
