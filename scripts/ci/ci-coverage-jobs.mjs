import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseCoverageShard } from './ci-coverage-shards.mjs';

const windowsMergeStep = 'Merge Windows coverage';
const linuxMergeStep = 'Merge Linux coverage';
const linuxBuildJob = 'ubuntu-24.04 / Node.js 24 / shared coverage build';
const linuxBuildUpload = 'Upload prepared coverage build';
const buildDownloadStep = attempt => `Download prepared Linux build (attempt ${attempt})`;
const windowsGates = 'windows-2025 / Node.js 24 / common gates';
const windowsConsumers = 'windows-2025 / Node.js 24 / native build and consumers';
const windowsTypes = 'windows-2025 / Node.js 24 / native build and types';
const windowsLint = 'windows-2025 / Node.js 24 / lint';
const windowsConsumerStep = 'Verify native Windows build and remaining consumers';
const windowsCompareStep = 'Compare native Windows build before typecheck';
const windowsTypecheckStep = 'Typecheck the verified Windows build';
const jobName = index => `windows-2025 / Node.js 24 / shard ${index}`;
const linuxJobName = index => `ubuntu-24.04 / Node.js 24 / shard ${index}`;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const windowsCoverageNames = count => Array.from({ length: count }, (_, offset) => jobName(offset + 1));
const linuxCoverageNames = count => Array.from({ length: count }, (_, offset) => linuxJobName(offset + 1));
const completedStep = (job, name) => job.steps?.some(step => step.name === name
  && step.status === 'completed' && step.conclusion === 'success');

function latestJobs(run, jobs, names, prefix = 'CI_WINDOWS') {
  const latest = new Map();
  for (const job of jobs) {
    if (!names.includes(job.name)) continue;
    if (String(job.run_id) !== run.id || job.head_sha !== run.revision || !positiveInteger(job.id)
      || !positiveInteger(job.run_attempt) || job.run_attempt > run.attempt) throw new Error(`${prefix}_JOB_BINDING`);
    const previous = latest.get(job.name);
    if (previous?.run_attempt === job.run_attempt) throw new Error(`${prefix}_JOB_BINDING`);
    if (!previous || job.run_attempt > previous.run_attempt) latest.set(job.name, job);
  }

  return names.map(name => latest.get(name));
}

export function inspectReleaseCoverageJobs(run, jobs) {
  const names = Array.from({ length: run.count }, (_, index) => 'Release coverage ' + (index + 1));
  const selected = latestJobs(run, jobs, names, 'RELEASE_COVERAGE');
  for (const job of selected) {
    if (job?.run_attempt !== run.attempt || job.status !== 'completed') continue;
    if (job.conclusion !== 'success' || !completedStep(job, 'Upload Release coverage')) throw new Error('RELEASE_COVERAGE_FAILED');
  }
  if (selected.some(job => job?.run_attempt !== run.attempt || job.status !== 'completed')) return undefined;
  return selected.map(job => job.run_attempt);
}

export function inspectLinuxCoverageBuild(run, jobs) {
  const [build] = latestJobs(run, jobs, [linuxBuildJob]);
  if (build?.status !== 'completed') return undefined;
  if (build.conclusion !== 'success' || !completedStep(build, linuxBuildUpload)) throw new Error('CI_LINUX_BUILD_FAILED');
  return build.run_attempt;
}

export function requireLatestLinuxBuild(run, jobs) {
  const attempt = inspectLinuxCoverageBuild(run, jobs);
  if (!attempt) throw new Error('CI_LINUX_BUILD_FAILED');
  const names = [windowsGates, ...windowsCoverageNames(run.count), windowsConsumers, windowsTypes, windowsLint];
  const steps = latestJobs(run, jobs, names);
  for (const [index, job] of steps.entries()) {
    const name = names[index];
    if (job?.status !== 'completed' || job.conclusion !== 'success'
      || !completedStep(job, buildDownloadStep(attempt))) {
      throw new Error(`CI_WINDOWS_BUILD_REQUIRED: ${name} must verify Linux build attempt ${attempt}`);
    }
    if (name === windowsConsumers && !completedStep(job, windowsConsumerStep)) {
      throw new Error('CI_WINDOWS_CONSUMER_REQUIRED: native build comparison and consumer checks must pass');
    }
    if (name === windowsTypes && (!completedStep(job, windowsCompareStep) || !completedStep(job, windowsTypecheckStep))) {
      throw new Error('CI_WINDOWS_TYPECHECK_REQUIRED: native build comparison and workspace typecheck must pass');
    }
    if (name === windowsLint && (!completedStep(job, 'Restore Linux build for Windows lint') || !completedStep(job, 'Run required Windows lint'))) {
      throw new Error('CI_WINDOWS_LINT_REQUIRED: build restoration and Windows lint must pass');
    }
  }
  for (const [runner, platform] of [['windows-2025', 'Windows'], ['ubuntu-24.04', 'Linux']]) {
    const name = `${runner} / Node.js 24 / script tests`, prefix = `CI_${platform.toUpperCase()}`;
    const [job] = latestJobs(run, jobs, [name], prefix);
    if (job?.status !== 'completed' || job.conclusion !== 'success'
      || !completedStep(job, buildDownloadStep(attempt))
      || !completedStep(job, `Restore Linux build for ${platform} scripts`)) {
      throw new Error(`${prefix}_BUILD_REQUIRED: ${name} must verify Linux build attempt ${attempt}`);
    }
    if (!completedStep(job, `Run required ${platform} script tests`)) {
      throw new Error(`${prefix}_SCRIPTS_REQUIRED: the full ${platform} script suite must pass`);
    }
  }
  return attempt;
}

export function inspectWindowsCoverageJobs(run, jobs, verifyMerge = false) {
  return inspectCoverageJobs(run, jobs, windowsCoverageNames(run.count), windowsMergeStep, 'CI_WINDOWS', verifyMerge);
}

export function inspectLinuxCoverageJobs(run, jobs, verifyMerge = false, buildAttempt) {
  return inspectCoverageJobs(run, jobs, linuxCoverageNames(run.count), linuxMergeStep, 'CI_LINUX', verifyMerge, buildAttempt);
}

function inspectCoverageJobs(run, jobs, names, mergeStep, prefix, verifyMerge, buildAttempt) {
  const ordered = latestJobs(run, jobs, names, prefix);
  const merger = ordered[run.index - 1];
  const siblings = verifyMerge ? ordered : ordered.filter((_, offset) => offset !== run.index - 1);
  for (const job of siblings.filter(row => row?.status === 'completed')) {
    if (job.conclusion !== 'success') throw new Error(`${prefix}_SHARD_FAILED: ${job.name}`);
  }
  if (!merger || siblings.some(job => job?.status !== 'completed')) return undefined;
  if (verifyMerge) {
    if (ordered.some(job => job.run_attempt > merger.run_attempt)
      || !completedStep(merger, mergeStep)) {
      throw new Error(`${prefix}_MERGE_REQUIRED: rerun the shard that merges coverage`);
    }
    const staleBuild = buildAttempt === undefined ? undefined : ordered.find(job => !completedStep(job, buildDownloadStep(buildAttempt)));
    if (staleBuild) {
      throw new Error(`${prefix}_BUILD_REQUIRED: ${staleBuild.name} must verify Linux build attempt ${buildAttempt}`);
    }
  } else if (merger.run_attempt !== run.attempt || merger.status !== 'in_progress') {
    throw new Error(`${prefix}_JOB_BINDING`);
  }
  return ordered.map(job => job.run_attempt);
}

async function readJobs(run, repository, token, deadline) {
  const jobs = [];
  let page = 1, pages;
  do {
    const url = `https://api.github.com/repos/${repository}/actions/runs/${run.id}/jobs?filter=all&per_page=100&page=${page}`;
    const signal = globalThis.AbortSignal.any([deadline, globalThis.AbortSignal.timeout(10_000)]);
    const response = await globalThis.fetch(url, { redirect: 'error', signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
    if (!response.ok) throw new Error(`CI_WINDOWS_JOB_API: ${response.status}`);
    const result = await response.json();
    if (!Array.isArray(result.jobs) || !positiveInteger(result.total_count) || result.total_count > 1_000) throw new Error('CI_WINDOWS_JOB_API_INVALID');
    pages ??= Math.ceil(result.total_count / 100);
    jobs.push(...result.jobs);
  } while (page++ < pages);
  return jobs;
}

async function runCommand([mode, shard, linuxShard], env) {
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: id, GITHUB_SHA: revision, GH_TOKEN: token } = env;
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!['wait', 'verify', 'wait-build', 'wait-linux', 'wait-release'].includes(mode) || !/^[\w.-]+\/[\w.-]+$/u.test(repository ?? '')
    || !/^[1-9]\d*$/u.test(id ?? '') || !/^[a-f0-9]{40}$/u.test(revision ?? '')
    || !positiveInteger(attempt) || !token || (mode !== 'verify' && !env.GITHUB_OUTPUT)) throw new Error('CI_WINDOWS_JOB_INPUT');
  const waitBuild = mode === 'wait-build';
  const run = { id, revision, attempt, ...(waitBuild ? {} : parseCoverageShard(shard)) };
  const linuxRun = mode === 'verify' ? { ...run, ...parseCoverageShard(linuxShard) } : undefined;
  const inspect = mode === 'wait-release' ? inspectReleaseCoverageJobs
    : mode === 'wait-linux' ? inspectLinuxCoverageJobs : inspectWindowsCoverageJobs;
  const deadline = globalThis.AbortSignal.timeout(mode === 'verify' ? 25_000 : 360_000);
  for (;;) {
    const jobs = await readJobs(run, repository, token, deadline);
    if (waitBuild) {
      const built = inspectLinuxCoverageBuild(run, jobs);
      if (built) {
        await appendFile(env.GITHUB_OUTPUT, `attempt=${built}\n`);
        process.stdout.write(`Windows coverage prepared build: attempt ${built}.\n`);
        return;
      }
    } else {
      const attempts = inspect(run, jobs, mode === 'verify');
      if (attempts) {
        if (mode === 'verify') {
          const latestBuild = requireLatestLinuxBuild(run, jobs);
          if (!inspectLinuxCoverageJobs(linuxRun, jobs, true, latestBuild)) throw new Error('CI_LINUX_MERGE_REQUIRED');
        } else {
          await appendFile(env.GITHUB_OUTPUT, `attempts=${attempts.join(',')}\n`);
        }
        process.stdout.write(`CI coverage ${mode}: shard attempts ${attempts.join(', ')}.\n`);
        return;
      }
    }
    if (mode === 'verify') throw new Error('CI_WINDOWS_MERGE_REQUIRED');
    await delay(3_000, undefined, { signal: deadline });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(process.argv.slice(2), process.env);
}
