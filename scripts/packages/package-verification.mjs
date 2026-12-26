import { access, lstat, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { testWorkerTiers } from '../testing/test-worker-budget.mjs';

const consumerScriptName = 'package-consumer/verify.mjs';

const exists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

export const loadPackageVerification = async (packageValue) => {
  const configurationPath = resolve(packageValue.packageRoot, 'package.verify.json');
  let configuration;
  try {
    configuration = JSON.parse(await readFile(configurationPath, 'utf8'));
  } catch (error) {
    throw new Error(`${packageValue.name} requires a valid package.verify.json`, { cause: error });
  }
  if (
    configuration == null
    || typeof configuration !== 'object'
    || Array.isArray(configuration)
    || !Array.isArray(configuration.browserExports)
    || configuration.browserExports.some((value) => typeof value !== 'string')
  ) {
    throw new Error(`${packageValue.name} package.verify.json must declare browserExports`);
  }
  const exportNames = new Set(packageValue.exports.map(({ subpath }) => subpath));
  const browserExports = [...new Set(configuration.browserExports)].sort();
  for (const subpath of browserExports) {
    if (!exportNames.has(subpath)) {
      throw new Error(`${packageValue.name} declares unknown browser export ${subpath}`);
    }
  }
  const candidate = resolve(packageValue.packageRoot, consumerScriptName);
  const coverageWorkers = configuration.coverageWorkers ?? testWorkerTiers.at(-1);
  if (!testWorkerTiers.includes(coverageWorkers)) {
    throw new Error(`${packageValue.name} coverageWorkers must be ${testWorkerTiers.join(', ')}`);
  }
  const consumerScript = await exists(candidate) ? candidate : undefined;
  const consumerSmokePriority = configuration.consumerSmokePriority;
  if (consumerSmokePriority !== undefined && (consumerScript === undefined
    || !Number.isSafeInteger(consumerSmokePriority) || consumerSmokePriority <= 0)) {
    throw new Error(`${packageValue.name} has invalid consumerSmokePriority`);
  }
  const quickTests = configuration.quickTests;
  const consumerDependencies = configuration.consumerDependencies;
  if (consumerDependencies !== undefined && (!Array.isArray(consumerDependencies) || consumerDependencies.length > 32
    || new Set(consumerDependencies).size !== consumerDependencies.length
    || consumerDependencies.some(name => typeof name !== 'string' || name === packageValue.name
      || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name)))) {
    throw new Error(`${packageValue.name} has invalid consumerDependencies`);
  }
  if (quickTests !== undefined && (!Array.isArray(quickTests) || quickTests.length === 0
    || new Set(quickTests).size !== quickTests.length || quickTests.some(path => typeof path !== 'string'
      || !/^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) || path.includes('\\') || path.split('/').includes('..'))))
    throw new Error(`${packageValue.name} package.verify.json has invalid quickTests`);
  if (packageValue.bins.length > 0 && consumerScript === undefined) {
    throw new Error(`${packageValue.name} exposes a binary and requires a consumer smoke`);
  }
  const shardWeights = {};
  for (const field of ['coverageShardWeights', 'linuxCiCoverageShardWeights', 'windowsCoverageShardWeights']) {
    const weights = configuration[field];
    if (weights === undefined) continue;
    if (!weights || typeof weights !== 'object' || Array.isArray(weights)
      || Object.keys(weights).length > 128) throw new Error(`${packageValue.name} has invalid ${field}`);
    for (const [path, weight] of Object.entries(weights)) {
      if (!/^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')
        || typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 86_400) throw new Error(`${packageValue.name} has invalid ${field}`);
      try {
        const info = await lstat(resolve(packageValue.packageRoot, path));
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('test weight requires a regular file');
      } catch (error) { throw new Error(`${packageValue.name} ${field} references a missing test`, { cause: error }); }
    }
    shardWeights[field] = weights;
  }
  const windowsSerialCoverageTests = configuration.windowsSerialCoverageTests;
  if (windowsSerialCoverageTests !== undefined) {
    if (!Array.isArray(windowsSerialCoverageTests) || windowsSerialCoverageTests.length === 0 || windowsSerialCoverageTests.length > 128
      || new Set(windowsSerialCoverageTests).size !== windowsSerialCoverageTests.length) {
      throw new Error(`${packageValue.name} has invalid windowsSerialCoverageTests`);
    }
    for (const path of windowsSerialCoverageTests) {
      if (typeof path !== 'string' || !/^tests\/[a-zA-Z0-9_./-]+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error(`${packageValue.name} has invalid windowsSerialCoverageTests`);
      }
      try {
        if (!(await lstat(resolve(packageValue.packageRoot, path))).isFile()) throw new Error('serial coverage requires a regular file');
      } catch (error) { throw new Error(`${packageValue.name} windowsSerialCoverageTests references a missing test`, { cause: error }); }
    }
  }
  const { windowsFastSerialCoverageTests: fastSerial } = configuration;
  if (fastSerial !== undefined && (!windowsSerialCoverageTests || !Array.isArray(fastSerial)
    || new Set(fastSerial).size !== fastSerial.length || fastSerial.some(path => !windowsSerialCoverageTests.includes(path)))) {
    throw new Error(packageValue.name + ' has invalid windowsFastSerialCoverageTests');
  }
  return { browserExports, consumerScript, coverageWorkers, ...(quickTests ? { quickTests } : {}),
    ...(fastSerial ? { windowsFastSerialCoverageTests: fastSerial } : {}),
    ...(consumerSmokePriority === undefined ? {} : { consumerSmokePriority }),
    ...(consumerDependencies === undefined ? {} : { consumerDependencies }),
    ...shardWeights,
    ...(windowsSerialCoverageTests === undefined ? {} : { windowsSerialCoverageTests }) };
};

const importSpecifierPattern = /(?:\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\))/gu;

const readImportSpecifiers = (source) => [...source.matchAll(importSpecifierPattern)]
  .map((match) => match[1] ?? match[2]);

export const verifyBrowserBoundaries = async (packages) => {
  const exportsBySpecifier = new Map();
  const packagesByName = new Map();
  for (const packageValue of packages) {
    packagesByName.set(packageValue.name, packageValue);
    for (const entry of packageValue.exports) {
      exportsBySpecifier.set(entry.specifier, { entry, packageValue });
    }
  }
  const visited = new Set();
  const visit = async (packageValue, path, chain) => {
    const key = `${packageValue.name}:${path}`;
    if (visited.has(key)) return;
    visited.add(key);
    const source = await readFile(path, 'utf8');
    for (const specifier of readImportSpecifiers(source)) {
      if (specifier.startsWith('node:') || specifier === 'ws') {
        throw new Error(`${chain.join(' -> ')} imports forbidden browser dependency ${specifier}`);
      }
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(path), specifier);
        await visit(packageValue, target, [...chain, specifier]);
        continue;
      }
      const workspaceExport = exportsBySpecifier.get(specifier);
      if (workspaceExport !== undefined) {
        await visit(
          workspaceExport.packageValue,
          resolve(workspaceExport.packageValue.packageRoot, workspaceExport.entry.importTarget),
          [...chain, specifier],
        );
        continue;
      }
      const workspacePackage = [...packagesByName.keys()].find(
        (name) => specifier === name || specifier.startsWith(`${name}/`),
      );
      if (workspacePackage !== undefined) {
        throw new Error(`${chain.join(' -> ')} imports unknown workspace export ${specifier}`);
      }
    }
  };

  for (const packageValue of packages) {
    for (const subpath of packageValue.verification.browserExports) {
      const entry = packageValue.exports.find((candidate) => candidate.subpath === subpath);
      await visit(
        packageValue,
        resolve(packageValue.packageRoot, entry.importTarget),
        [entry.specifier],
      );
    }
  }
};

export const createConsumerConfiguration = ({ packages, references }) => {
  const entries = [...packages]
    .sort(({ name: left }, { name: right }) => left.localeCompare(right))
    .map(({ name }) => {
      const reference = references.get(name);
      if (typeof reference !== 'string') throw new Error(`missing consumer reference for ${name}`);
      return [name, reference];
    });
  const dependencies = Object.fromEntries(entries);
  return { dependencies, overrides: { ...dependencies } };
};

export const createConsumerImportScript = (packages) => {
  const specifiers = packages.flatMap(({ exports }) => exports.map(({ specifier }) => specifier));
  return [
    ...specifiers.sort((left, right) => left.localeCompare(right)).map(
      (specifier) => `await import(${JSON.stringify(specifier)});`,
    ),
    "console.log('Clean package consumer imported every public entry.');",
    '',
  ].join('\n');
};

export const createPnpmWorkspaceConfiguration = (baseConfiguration, overrides) => [
  baseConfiguration.trimEnd(),
  '',
  'overrides:',
  ...Object.entries(overrides)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, reference]) => `  ${JSON.stringify(name)}: ${JSON.stringify(reference)}`),
  '',
].join('\n');
