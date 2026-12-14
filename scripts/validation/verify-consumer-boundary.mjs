import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { parse } from 'yaml';
import { listWorkspaceCheckInputs } from '../check/check-fingerprint.mjs';
import { discoverWorkspacePackageModel, workspaceDependencyKinds } from '../packages/workspace-packages.mjs';

const isSource = /\.[cm]?[jt]sx?$/u;
const isManifest = /(?:^|\/)package\.json$/u;
const isTypeScriptConfig = /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/u;
const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/u;
const isMarkdown = /\.md$/iu;
const exactVersion = '(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[\\w.-]+)?(?:\\+[\\w.-]+)?';
const registryPin = new RegExp('^' + exactVersion + '$', 'u');
const workspacePin = new RegExp('^workspace:(?:[~^*]|[~^]?' + exactVersion + ')$', 'u');
const historyHeading = /^\s{0,3}#{1,6}\s+(?:(?:(?:本次|消费者?|消费方|应用|项目)\s*)?(?:准入|接入)(?:场景)?(?:记录|历史|证据)|(?:消费者?|消费方|应用|项目)\s*(?:迁移|发布|部署|上线)(?:记录|历史|证据)|(?:(?:consumer|application)\s+)?(?:adoption|integration|onboarding)\s+(?:records?|history|evidence)\b)/iu;
const historyStatement = /(?:为首个(?:接入|消费)场景|as (?:the|its) first (?:consumer|integration partner)\b)/iu;
const properName = '([A-Z][A-Za-z0-9]*[a-z][A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+(?:[ -][A-Z][a-z0-9]+)+)';
const quotedName = '\\x60?' + properName + '\\x60?';
const consumerStatements = [
  new RegExp('[由被]\\s*' + quotedName + '\\s*(?:调用|使用|消费|接入|集成|部署)', 'gu'),
  new RegExp('\\b(?:used|called|consumed|adopted|integrated|deployed) by\\s+' + quotedName + '\\b', 'gu'),
  new RegExp('\\b' + quotedName + '\\s+(?:uses|calls|consumes|adopts|integrates|deploys)\\b', 'gu'),
];
const packagePath = /(?:^|[^\w./\\-])(?:\.\/)?packages[\\/]([\w.-]+)[\\/](?:src|tests|package-consumer)(?=[\\/]|[^\w.-]|$)/giu;
const layeredPackageId = /^(?:[a-z0-9]+-){2,}(?:app|backend|client|core|frontend|server|service|web)$/iu;
const explicitFixtureId = /^(?:example|fixture|sample)-/iu;
const githubCoordinates = /(?:\bgithub\.com[:/]|\bapi\.github\.com\/repos\/)([\w.-]+)\/([\w.-]+)/giu;

const dependencyEntries = manifest => workspaceDependencyKinds.flatMap(kind => Object.entries(manifest[kind] ?? {}));
const distinct = values => [...new Set(values)];
const modulePath = value => /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[a-z]:|file:)/iu.test(value);
const escapesRepository = (path, value) => {
  const normalized = value.replaceAll('\\', '/');
  const target = posix.join(posix.dirname(path), normalized);
  return /^(?:\/|[a-z]:|file:)/iu.test(normalized) || target === '..' || target.startsWith('../');
};
const packageName = specifier => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
const normalizeName = value => value.toLowerCase().replace(/[^a-z0-9]/gu, '');
const normalizeRepository = value => value.toLowerCase().replace(/\.git$/u, '');
const npmScope = name => name.startsWith('@') ? name.split('/')[0] : undefined;
const mappingTargets = mapping => typeof mapping === 'string' ? [mapping]
  : mapping && typeof mapping === 'object' ? Object.values(mapping).flatMap(mappingTargets) : [];

function inspectDependencies(manifest, workspaceNames, scopes, report) {
  for (const [name, version] of dependencyEntries(manifest)) {
    if (workspacePin.test(version) && workspaceNames.has(name)) continue;
    if (typeof version === 'string' && version.startsWith('workspace:')) {
      report('UNKNOWN_WORKSPACE_DEPENDENCY', name + '@' + version);
    } else if (!registryPin.test(version)) {
      report('NON_REGISTRY_DEPENDENCY', name + '@' + version);
    } else if (scopes.has(npmScope(name)) && !workspaceNames.has(name)) {
      report('EXTERNAL_ORG_PACKAGE', name + '@' + version);
    }
  }
}

function inspectDocumentation(source, knownNames, report) {
  source.split(/\r?\n/u).forEach((line, index) => {
    if (historyHeading.test(line) || historyStatement.test(line)) {
      report('CONSUMER_HISTORY', undefined, index + 1);
      return;
    }
    const names = consumerStatements.flatMap(pattern => [...line.matchAll(pattern)].map(match => match[1]));
    const consumer = names.find(name => !knownNames.has(normalizeName(name)));
    if (consumer) report('NAMED_CONSUMER', consumer, index + 1);
  });
}

function inspectCoordinates(source, repository, report) {
  if (!repository) return;
  const owner = repository.split('/')[0];
  for (const [, organization, name] of source.matchAll(githubCoordinates)) {
    const target = normalizeRepository(organization + '/' + name);
    if (organization.toLowerCase() === owner && target !== repository) report('EXTERNAL_ORG_REPOSITORY', target);
  }
}

function inspectPackagePaths(source, directories, report) {
  const names = distinct([...source.matchAll(packagePath)].map(match => match[1]));
  for (const name of names) {
    if (!directories.has(name) && layeredPackageId.test(name) && !explicitFixtureId.test(name)) {
      report('UNREGISTERED_PACKAGE_PATH', name);
    }
  }
}

function inspectModules(path, specifiers, declared, report) {
  for (const specifier of distinct(specifiers)) {
    if (modulePath(specifier) || /^https?:/iu.test(specifier)) {
      if (escapesRepository(path, specifier) || /^https?:/iu.test(specifier)) {
        report('EXTERNAL_MODULE_PATH', specifier);
      }
    } else if (declared && !specifier.startsWith('#') && !specifier.includes(':') && !isBuiltin(specifier)
      && !declared.has(packageName(specifier))) {
      report('UNDECLARED_MODULE', specifier);
    }
  }
}

function inspectConfig(path, source, report) {
  const { config, error } = ts.parseConfigFileTextToJson(path, source);
  if (error) {
    report('INVALID_TYPESCRIPT_CONFIG', ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    return;
  }
  const { compilerOptions = {}, extends: base, files, include, references } = config;
  const { baseUrl, paths, rootDirs, typeRoots } = compilerOptions;
  const basePath = baseUrl === undefined ? path : posix.join(posix.dirname(path), baseUrl, 'tsconfig.json');
  for (const entry of [
    ...[base].flat().filter(value => typeof value === 'string' && modulePath(value)),
    baseUrl, ...(files ?? []), ...(include ?? []), ...(rootDirs ?? []), ...(typeRoots ?? []),
    ...(references ?? []).map(reference => reference.path),
  ]) {
    if (typeof entry === 'string' && escapesRepository(path, entry)) report('EXTERNAL_CONFIG_PATH', entry);
  }
  for (const target of Object.values(paths ?? {}).flat()) {
    if (escapesRepository(basePath, target)) report('EXTERNAL_CONFIG_PATH', target);
  }
}

function inspectWorkflow(source, repository, report) {
  const { jobs } = parse(source);
  for (const job of Object.values(jobs ?? {})) {
    for (const use of [job.uses, ...(job.steps ?? []).map(step => step.uses)]) {
      const target = typeof use === 'string' ? /^([\w.-]+\/[\w.-]+)[/@]/u.exec(use)?.[1] : undefined;
      if (target) inspectCoordinates('github.com/' + target, repository, report);
    }
    for (const step of job.steps ?? []) {
      const target = step.with?.repository;
      if (step.uses?.startsWith('actions/checkout@') && target !== undefined
        && String(target).toLowerCase() !== repository && !/^\$\{\{\s*github\.repository\s*\}\}$/u.test(target)) {
        report('EXTERNAL_CHECKOUT', target);
      }
    }
  }
}

export function findConsumerBoundaryViolations(files, workspaceNames) {
  const issues = [];
  const manifests = new Map([...files].filter(([path]) => isManifest.test(path))
    .map(([path, source]) => [posix.dirname(path), JSON.parse(source)]));
  const root = manifests.get('.');
  const repositoryUrl = root?.repository?.url;
  const repository = typeof repositoryUrl === 'string'
    ? Array.from(repositoryUrl.matchAll(githubCoordinates), ([, owner, name]) => normalizeRepository(owner + '/' + name))[0]
    : undefined;
  const scopes = new Set([...workspaceNames].map(npmScope).filter(Boolean));
  const directories = new Set([...manifests].filter(([, manifest]) => workspaceNames.has(manifest.name))
    .map(([directory]) => posix.basename(directory)));
  const knownNames = new Set([...manifests.values()].flatMap(manifest => [
    manifest.name, ...dependencyEntries(manifest).map(([name]) => name),
  ]).filter(Boolean).flatMap(name => [normalizeName(name), normalizeName(name.split('/').at(-1))]));
  const rootDeclared = dependencyEntries(root ?? {}).map(([name]) => name);
  for (const [path, source] of files) {
    const report = (code, reference, line) => issues.push({ path, code, reference, line });
    inspectCoordinates(source, repository, report);
    if (isMarkdown.test(path) || isSource.test(path)) inspectPackagePaths(source, directories, report);
    if (isMarkdown.test(path)) {
      inspectDocumentation(source, knownNames, report);
    } else if (isTypeScriptConfig.test(path)) {
      inspectConfig(path, source, report);
    } else if (isWorkflow.test(path)) {
      inspectWorkflow(source, repository, report);
    } else if (isManifest.test(path) || isSource.test(path)) {
      let owner = posix.dirname(path);
      while (owner !== '.' && !manifests.has(owner)) owner = posix.dirname(owner);
      const manifest = manifests.get(owner) ?? {};
      const verificationSource = files.get(posix.join(owner, 'package.verify.json'));
      const extras = posix.relative(owner, path).startsWith('package-consumer/') && verificationSource
        ? (JSON.parse(verificationSource).consumerDependencies ?? []).filter(name => workspaceNames.has(name))
        : [];
      const declared = new Set([manifest.name, ...rootDeclared, ...dependencyEntries(manifest).map(([name]) => name), ...extras]);
      if (isManifest.test(path)) {
        inspectDependencies(manifest, workspaceNames, scopes, report);
        inspectModules(path, mappingTargets(manifest.imports), declared, report);
      } else {
        const { importedFiles, referencedFiles } = ts.preProcessFile(source, true, false);
        inspectModules(path, importedFiles.map(value => value.fileName), declared, report);
        if (source.includes('require')) {
          // createRequire 可绑定到另一个已声明的工具包，具体依赖由该包声明。
          const known = new Set(importedFiles.map(value => value.fileName));
          const additional = ts.preProcessFile(source, true, true).importedFiles
            .map(value => value.fileName).filter(specifier => !known.has(specifier));
          inspectModules(path, additional, undefined, report);
        }
        for (const { fileName } of referencedFiles) {
          if (escapesRepository(path, fileName)) report('EXTERNAL_MODULE_PATH', fileName);
        }
      }
    }
  }
  return issues;
}

export async function verifyConsumerBoundary(repositoryRoot, paths, workspaceNames) {
  const canonicalRoot = await realpath(repositoryRoot);
  const entries = await Promise.all(paths.filter(path => isMarkdown.test(path) || isManifest.test(path)
    || isSource.test(path) || isTypeScriptConfig.test(path) || isWorkflow.test(path)
    || posix.basename(path) === 'package.verify.json').map(async path => {
    const target = resolve(canonicalRoot, path);
    try {
      const metadata = await lstat(target);
      if (!metadata.isFile()) throw new Error('INVALID_BOUNDARY_INPUT ' + path);
      const local = relative(canonicalRoot, await realpath(target));
      if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) {
        throw new Error('INVALID_BOUNDARY_INPUT ' + path);
      }
      return [path, await readFile(target, 'utf8')];
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  }));
  return findConsumerBoundaryViolations(new Map(entries.filter(Boolean)), workspaceNames);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
  const { packages } = await discoverWorkspacePackageModel({ repositoryRoot });
  const issues = await verifyConsumerBoundary(repositoryRoot, listWorkspaceCheckInputs(repositoryRoot),
    new Set(packages.map(value => value.name)));
  for (const { path, code, reference, line } of issues) {
    process.stderr.write(path + (line ? ':' + line : '') + ' ' + code + (reference ? ' ' + reference : '') + '\n');
  }
  if (issues.length) process.exitCode = 1;
}
