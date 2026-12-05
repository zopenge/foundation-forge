import { resolve } from 'node:path';
import { BaseSequencer } from 'vitest/node';

/** 调度提示只决定归属；测试集合和成功门禁仍由完整合并独立核对。 */
export function balanceCoverageShards(files, weights, count, { exclusiveProject, workers = 1, concurrentShard } = {}) {
  if (!Number.isSafeInteger(count) || count < 2 || count > 8 || files.length < count) throw new Error('CI_SHARD_ARGUMENT');
  if (concurrentShard !== undefined && (!Number.isSafeInteger(concurrentShard) || concurrentShard < 1 || concurrentShard > count)) {
    throw new Error('CI_SHARD_ARGUMENT');
  }
  const paths = files.map(value => resolve(value.moduleId)), known = new Set(paths);
  if (known.size !== paths.length) throw new Error('CI_SHARD_SPEC_DUPLICATE');
  const hints = new Map(Object.entries(weights).map(([path, weight]) => [resolve(path), weight]));
  for (const [path, weight] of hints) if (!known.has(path) || typeof weight !== 'number' || !Number.isFinite(weight)
    || weight <= 0 || weight > 86_400) throw new Error('CI_SHARD_WEIGHT_INVALID');
  // 独占文件执行时其他槽不能同时做测试，按其占用的容量计入分片权重。
  const ordered = files.map((spec, index) => {
    const exclusive = !!exclusiveProject && spec.project?.name === exclusiveProject;
    return { spec, path: paths[index], exclusive, weight: (hints.get(paths[index]) ?? 1) * (exclusive ? workers : 1) };
  })
    .sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const parts = Array.from({ length: count }, (_, index) => ({ weight: 0, files: [], concurrent: index + 1 === concurrentShard }));
  const concurrentFileLimit = Math.ceil(files.length / count);
  for (const row of ordered) {
    // 与消费者共用 runner 的分片使用一半槽位，并且只执行普通覆盖率。
    let target, fastest = Infinity;
    for (const part of parts) {
      if (part.concurrent && (row.exclusive || hints.has(row.path) || part.files.length >= concurrentFileLimit)) continue;
      const projected = (part.weight + row.weight) * (part.concurrent ? 2 : 1);
      if (projected < fastest) { target = part; fastest = projected; }
    }
    target.weight += row.weight; target.files.push(row.spec);
  }
  if (parts.some(part => !part.files.length)) throw new Error('CI_SHARD_INCOMPLETE');
  return parts.map(part => part.files);
}

export default class CoverageShardSequencer extends BaseSequencer {
  async sort(files) {
    const ordered = await super.sort(files);
    const { forgeCoverageFullOrder, forgeCoverageShardOrder, forgeCoverageShardWeights } = this.ctx.config.provide;
    if (!forgeCoverageFullOrder && !forgeCoverageShardOrder) return ordered;
    const hints = new Map(Object.entries(forgeCoverageShardWeights ?? {})
      .map(([path, weight]) => [resolve(path), weight]));
    const paths = new Set(files.map(spec => resolve(spec.moduleId)));
    if (paths.size !== files.length || [...hints].some(([path, weight]) => (forgeCoverageFullOrder && !paths.has(path))
      || typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 86_400)) throw new Error('FULL_COVERAGE_WEIGHT_INVALID');
    // 无提示的文件保留原排序；只将包内声明的长场景提到前面，不改变测试集合。
    return ordered.map((spec, index) => ({ spec, index, weight: hints.get(resolve(spec.moduleId)) ?? 1 }))
      .sort((a, b) => b.weight - a.weight || a.index - b.index).map(value => value.spec);
  }
  async shard(files) {
    const { index, count } = this.ctx.config.shard;
    const { forgeCoverageShardWeights, forgeCoverageExclusiveProject, forgeCoverageShardWorkers, forgeCoverageConcurrentShard } = this.ctx.config.provide;
    return balanceCoverageShards(files, forgeCoverageShardWeights ?? {}, count, {
      exclusiveProject: forgeCoverageExclusiveProject, workers: forgeCoverageShardWorkers, concurrentShard: forgeCoverageConcurrentShard,
    })[index - 1];
  }
}
