import {
  inspectNpmVersion, readNpmPackageMetadata, verifyNpmTarball,
  type InspectNpmVersionOptions, type NpmPackageMetadataResult, type NpmRegistryRequest,
  type NpmTarballVerification, type NpmVersionInspection, type NpmVersionMetadata,
  type ReadNpmPackageMetadataOptions, type VerifyNpmTarballOptions,
} from '@openge/forge-npm-registry';

export async function verify(
  registry: string, name: string, version: string, expectedIntegrity: string, expectedBytes: number,
): Promise<NpmVersionInspection | NpmTarballVerification> {
  const request: NpmRegistryRequest = { registry, name, fetch, signal: AbortSignal.timeout(30_000) };
  const read: ReadNpmPackageMetadataOptions = { ...request, format: 'abbreviated' };
  const result: NpmPackageMetadataResult = await readNpmPackageMetadata(read);
  const options: InspectNpmVersionOptions = { result, version, expectedIntegrity };
  const inspection: NpmVersionInspection = inspectNpmVersion(options);
  if (inspection.status !== 'integrity_match') return inspection;
  const versionMetadata: NpmVersionMetadata = inspection.versionMetadata;
  const verification: VerifyNpmTarballOptions = {
    ...request, version, expectedIntegrity, versionMetadata, expectedBytes, maxBytes: 16 * 1024 * 1024,
  };
  return verifyNpmTarball(verification);
}
