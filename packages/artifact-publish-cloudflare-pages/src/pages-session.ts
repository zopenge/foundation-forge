import { uploadAssetSources, uploadPreparedAsset } from './assets.js';
import { PagesError } from './contracts.js';
import type { PagesSession, PagesSessionOptions } from './contracts.js';
import { createDeploymentCommands } from './deployments.js';
import { createPagesHttp } from './pages-http.js';
import { assetKeyPattern, checkLimits, object, pagesTarget } from './validation.js';

export function createPagesSession(options: PagesSessionOptions): PagesSession {
  const limits = checkLimits(options.limits);
  const target = pagesTarget(options);
  const { projectName } = options;
  const projectPath = '/accounts/' + options.accountId + '/pages/projects/' + projectName;
  const http = createPagesHttp(options, target.endpoint, limits);
  const deployments = createDeploymentCommands(http, projectPath, projectName, limits);
  let jwt: string | undefined;

  async function getUploadToken(signal: AbortSignal): Promise<string> {
    jwt ??= await http.request({ path: projectPath + '/upload-token', method: 'GET' }, signal, envelope => {
      const token = object(envelope?.result)?.jwt;
      if (typeof token !== 'string' || !/^[A-Za-z0-9._-]{16,8192}$/u.test(token)) throw new PagesError('RESPONSE_INVALID');
      return token;
    });
    return jwt;
  }

  async function writeBatch(body: string, count: number, signal: AbortSignal): Promise<void> {
    const credential = await getUploadToken(signal);
    await http.request({ path: '/pages/assets/upload', method: 'POST', body, credential }, signal, envelope => {
      // Cloudflare 可只返回成功 envelope，提供统计时则必须确认全部资产。
      if (envelope && !Object.hasOwn(envelope, 'result')) return;
      const result = object(envelope?.result);
      if (result?.successful_key_count !== count || !Array.isArray(result.unsuccessful_keys)
        || result.unsuccessful_keys.length !== 0) throw new PagesError('RESPONSE_INVALID');
    });
  }

  async function register(hashes: readonly string[], signal: AbortSignal): Promise<void> {
    const credential = await getUploadToken(signal);
    await http.request({ path: '/pages/assets/upsert-hashes', method: 'POST', body: JSON.stringify({ hashes }), credential },
      signal, () => undefined);
  }

  async function checkAsset(key: string, externalSignal?: AbortSignal): Promise<'present' | 'absent'> {
    if (typeof key !== 'string' || !assetKeyPattern.test(key)) throw new PagesError('INPUT_INVALID');
    return http.run(externalSignal, async signal => {
      const credential = await getUploadToken(signal);
      const body = JSON.stringify({ hashes: [key] });
      return http.request({ path: '/pages/assets/check-missing', method: 'POST', body, credential }, signal, envelope => {
        const result = envelope?.result;
        if (!Array.isArray(result) || result.length > 1 || (result.length === 1 && result[0] !== key)) {
          throw new PagesError('RESPONSE_INVALID');
        }
        return result.length ? 'absent' : 'present';
      });
    });
  }

  return Object.freeze<PagesSession>({
    target,
    get requestCount() { return http.requestCount; },
    project: signal => http.run(signal, deployments.getProject),
    uploadAsset: (asset, signal) => http.run(signal, active => uploadPreparedAsset(asset, limits,
      (body, count) => writeBatch(body, count, active), keys => register(keys, active))),
    uploadAssets: (files, signal) => http.run(signal, active => uploadAssetSources(files, limits, active,
      (body, count) => writeBatch(body, count, active), keys => register(keys, active))),
    checkAsset,
    submitDeployment: (submission, signal) => http.run(signal, active => deployments.submit(submission, active)),
    observeDeployment: (identity, reference, signal) => http.run(signal, active => deployments.observe(identity, reference, active)),
    close: http.close,
  });
}
