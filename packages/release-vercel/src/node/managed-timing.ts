import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import type { ReleaseTiming } from '../contracts.js';

type Stage = ReleaseTiming['stages'][number]['stage'];
type Observation = 'disk' | 'artifact' | 'provider' | 'journal';

class ObservationTime {
  private observations = 0;
  private active = 0;
  private started = 0;
  private elapsed = 0;

  async measure<T>(run: () => Promise<T>): Promise<T> {
    this.observations++;
    if (this.active++ === 0) this.started = performance.now();
    try { return await run(); }
    finally {
      if (--this.active === 0) this.elapsed += performance.now() - this.started;
    }
  }

  snapshot(now: number) {
    return { observations: this.observations, durationMs: Math.floor(this.elapsed + (this.active ? now - this.started : 0)) };
  }
}

export class ManagedTiming {
  private readonly started = performance.now();
  private stage: Stage = 'source';
  private offset = 0;
  private readonly stageTimes = new Map<Stage, number>();
  readonly observations = {
    disk: new ObservationTime(), artifact: new ObservationTime(), provider: new ObservationTime(), journal: new ObservationTime(),
  };

  enter(stage: Stage): void {
    if (this.stage === stage || this.stage === 'finalize') return;
    const elapsed = Math.floor(performance.now() - this.started);
    this.stageTimes.set(this.stage, (this.stageTimes.get(this.stage) ?? 0) + elapsed - this.offset);
    this.offset = elapsed; this.stage = stage;
  }

  snapshot(): ReleaseTiming {
    const now = performance.now(), elapsedMs = Math.floor(now - this.started);
    const stages = new Map(this.stageTimes);
    stages.set(this.stage, (stages.get(this.stage) ?? 0) + elapsedMs - this.offset);
    return {
      elapsedMs,
      stages: [...stages].map(([stage, durationMs]) => ({ stage, durationMs })),
      disk: this.observations.disk.snapshot(now),
      artifact: this.observations.artifact.snapshot(now),
      provider: this.observations.provider.snapshot(now),
      journal: this.observations.journal.snapshot(now),
    };
  }
}

const timing = new AsyncLocalStorage<ManagedTiming>();
export function withManagedTiming<T>(run: (current: ManagedTiming) => Promise<T>): Promise<T> {
  const current = new ManagedTiming();
  return timing.run(current, () => run(current));
}
export function enterManagedStage(stage: Stage): void {
  timing.getStore()?.enter(stage);
}
export function timeManagedObservation<T>(kind: Observation, run: () => Promise<T>): Promise<T> {
  return timing.getStore()?.observations[kind].measure(run) ?? run();
}
