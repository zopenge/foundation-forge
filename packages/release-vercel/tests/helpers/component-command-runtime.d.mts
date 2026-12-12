import type { Execution } from '../../src/node/execution.js';

export function readOnlyGit(args: readonly string[]): boolean;
export function installReadQueryComponentExecution(execution: typeof Execution,
  options?: { readOnlyCheckoutStatus?: boolean; fixtureManagementRoot?: string; managementOnly?: boolean;
    reuseSourceIdentity?: boolean; checkoutComponentRoot?: string; fixtureCheckoutRoot?: string }): () => void;
