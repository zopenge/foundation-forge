import type { DurableArtifactPublicationOptions, DurableArtifactStagingFilesystem, DurableStagedArtifact } from '@openge/forge-generated-artifacts/node';
import { ArtifactTransferError, type ArtifactStreamSink } from '../contracts.js';
import { artifactLocation, type NodeArtifactLocation } from './location.js';

export interface NodeArtifactStagingOptions extends NodeArtifactLocation, DurableArtifactPublicationOptions {
  readonly filesystem: DurableArtifactStagingFilesystem;
}

export function createNodeArtifactStagingSink(options: NodeArtifactStagingOptions): ArtifactStreamSink {
  const { rootDirectory, path } = artifactLocation(options);
  const { filesystem, mode } = options;
  if (typeof filesystem?.openStagedArtifact !== 'function' || (mode !== 'exclusive' && mode !== 'replace')) {
    throw new ArtifactTransferError('INVALID_OPTIONS');
  }
  let stage: Promise<DurableStagedArtifact> | undefined;
  let sealed = false;
  let discarding: Promise<void> | undefined;
  function acquire() {
    if (sealed || discarding) throw new ArtifactTransferError('INVALID_OPTIONS');
    return stage ??= filesystem.openStagedArtifact(rootDirectory, path, { mode });
  }
  return {
    async write(bytes, signal) {
      signal.throwIfAborted();
      const writer = await acquire();
      signal.throwIfAborted();
      await writer.write(bytes);
    },
    async commit(_integrity, signal) {
      signal.throwIfAborted();
      const writer = await acquire();
      signal.throwIfAborted();
      await writer.seal();
      sealed = true;
    },
    abort() {
      if (sealed) return Promise.resolve();
      return discarding ??= stage ? stage.then(writer => writer.discard()) : Promise.resolve();
    },
  };
}
