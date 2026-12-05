import { appendFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseCoverageShard } from './ci-coverage-shards.mjs';

const platforms = new Map([['windows-2025', 'Windows'], ['ubuntu-24.04', 'Linux']]);
const gatesStepName = 'Run Windows common gates and coverage';
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

export function inspectCoverageJobs(run, jobs, verifyMerge = false) {
  const platform = platforms.get(run.platform);
  if (!platform) throw new Error('CI_COVERAGE_JOB_INPUT');
  const names = Array.from({ length: run.count }, (_, offset) => `${run.platform} / Node.js 24 / shard ${offset + 1}`);
  const latest = new Map();
  for (const job of jobs) {
    if (!names.includes(job.name)) continue;
    if (String(job.run_id) !== run.id || job.head_sha !== run.revision || !positiveInteger(job.id)
      || !positiveInteger(job.run_attempt) || job.run_attempt > run.attempt) throw new Error('CI_COVERAGE_JOB_BINDING');
    const previous = latest.get(job.name);
    if (previous?.run_attempt === job.run_attempt) throw new Error('CI_COVERAGE_JOB_BINDING');
    if (!previous || job.run_attempt > previous.run_attempt) latest.set(job.name, job);
  }

  const ordered = names.map(name => latest.get(name));
  const merger = ordered[run.index - 1];
  const siblings = verifyMerge ? ordered : ordered.filter((_, offset) => offset !== run.index - 1);
  for (const job of siblings.filter(row => row?.status === 'completed')) {
    if (job.conclusion !== 'success') throw new Error(`CI_COVERAGE_SHARD_FAILED: ${job.name}`);
  }
  if (!merger || siblings.some(job => job?.status !== 'completed')) return undefined;
  if (run.gatesIndex !== undefined && !ordered[run.gatesIndex - 1]?.steps?.some(step =>
    step.name === gatesStepName && step.status === 'completed' && step.conclusion === 'success')) {
    if (!verifyMerge && run.gatesIndex === run.index && merger.status === 'in_progress') return undefined;
    throw new Error('CI_WINDOWS_GATES_REQUIRED');
  }
  if (verifyMerge) {
    if (ordered.some(job => job.run_attempt > merger.run_attempt)
      || !merger.steps?.some(step => step.name === `Merge ${platform} coverage` && step.status === 'completed' && step.conclusion === 'success')) {
      throw new Error(`CI_COVERAGE_MERGE_REQUIRED: rerun the ${platform} shard that merges coverage`);
    }
  } else if (merger.run_attempt !== run.attempt || merger.status !== 'in_progress') {
    throw new Error('CI_COVERAGE_JOB_BINDING');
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
    if (!response.ok) throw new Error(`CI_COVERAGE_JOB_API: ${response.status}`);
    const result = await response.json();
    if (!Array.isArray(result.jobs) || !positiveInteger(result.total_count) || result.total_count > 1_000) throw new Error('CI_COVERAGE_JOB_API_INVALID');
    pages ??= Math.ceil(result.total_count / 100);
    jobs.push(...result.jobs);
  } while (page++ < pages);
  return jobs;
}

async function runCommand([mode, platform, shard], env) {
  const { GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: id, GITHUB_SHA: revision, GH_TOKEN: token } = env;
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!['wait', 'verify'].includes(mode) || !platforms.has(platform) || !/^[\w.-]+\/[\w.-]+$/u.test(repository ?? '')
    || !/^[1-9]\d*$/u.test(id ?? '') || !/^[a-f0-9]{40}$/u.test(revision ?? '')
    || !positiveInteger(attempt) || !token || (mode === 'wait' && !env.GITHUB_OUTPUT)) throw new Error('CI_COVERAGE_JOB_INPUT');
  const run = { id, revision, attempt, platform, ...parseCoverageShard(shard) };
  if (platform === 'windows-2025' && env.FORGE_CI_WINDOWS_GATES_INDEX !== undefined) {
    const gatesIndex = Number(env.FORGE_CI_WINDOWS_GATES_INDEX);
    if (!positiveInteger(gatesIndex) || gatesIndex > run.count) throw new Error('CI_COVERAGE_JOB_INPUT');
    run.gatesIndex = gatesIndex;
  }
  const deadline = globalThis.AbortSignal.timeout(mode === 'wait' ? 360_000 : 25_000);
  for (;;) {
    const attempts = inspectCoverageJobs(run, await readJobs(run, repository, token, deadline), mode === 'verify');
    if (attempts) {
      if (mode === 'wait') await appendFile(env.GITHUB_OUTPUT, `attempts=${attempts.join(',')}\n`);
      process.stdout.write(`${platforms.get(platform)} coverage ${mode}: shard attempts ${attempts.join(', ')}.\n`);
      return;
    }
    if (mode === 'verify') throw new Error('CI_COVERAGE_MERGE_REQUIRED');
    await delay(3_000, undefined, { signal: deadline });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCommand(process.argv.slice(2), process.env);
}
