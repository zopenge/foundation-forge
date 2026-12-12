import { it } from 'vitest';

/** 常规 Windows CI 已有对应的真实路径时，扩展场景仍由 Linux CI 和完整验收执行。 */
export const windowsCoreReleaseCoverage = process.platform === 'win32' && process.env.FORGE_CHECK_WINDOWS_CORE_COVERAGE === '1';
export const fullReleaseIntegration = it.skipIf(windowsCoreReleaseCoverage);
