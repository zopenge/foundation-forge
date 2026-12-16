import { WorkspaceError } from '@openge/forge-workspace-fs';

export interface Lease {
  check(): void;
  release(): Promise<void>;
}

async function acquire(name: string, mode: LockMode): Promise<Lease> {
  let wake!: () => void;
  const wait = new Promise<void>(resolve => { wake = resolve; });
  let granted!: () => void;
  let failed!: () => void;
  const accepted = new Promise<void>((resolve, reject) => {
    granted = resolve;
    failed = () => reject(new WorkspaceError('LOCK_UNAVAILABLE'));
  });
  let held = false;
  const done = navigator.locks.request(name, { mode, ifAvailable: true }, async lock => {
    if (!lock) { failed(); return; }
    held = true;
    granted();
    await wait;
    held = false;
  }).catch(() => { held = false; failed(); });
  await accepted;
  return {
    check() { if (!held) throw new WorkspaceError('LOCK_UNAVAILABLE'); },
    async release() { wake(); await done; },
  };
}

/** 祖先共享锁允许不同文件并行写。删除子树要求同名独占锁，遇到在途写入立即失败。 */
export async function lockPath(namespace: string, path: string, mode: LockMode = 'exclusive'): Promise<Lease> {
  const leases: Lease[] = [];
  const release = async () => { await Promise.all(leases.map(lease => lease.release())); };
  try {
    let current = '';
    for (const part of path.slice(1).split('/')) {
      current += '/' + part;
      leases.push(await acquire(namespace + current, current === path ? mode : 'shared'));
    }
    return { release, check() { for (const lease of leases) lease.check(); } };
  } catch {
    await release();
    throw new WorkspaceError('LOCK_UNAVAILABLE');
  }
}
