import type { ArtifactStreamSource } from '@openge/forge-artifact-transfer';
import {
  assertHttpRangeResponse, createHttpRangeArtifactSource, planHttpRange,
  type HttpRangeArtifactSourceOptions, type HttpRangeOptions, type HttpRangePlan, type HttpRangeRequest,
  type HttpRangeResponse,
} from '@openge/forge-artifact-transfer/http';

const options: HttpRangeOptions = { byteLength: 10, startOffset: 3, segmentBytes: 4 };
const next: HttpRangePlan | undefined = planHttpRange(options);
declare const url: URL;
const request = ({ signal, range }: HttpRangeRequest): Promise<Response> => fetch(url, { signal, headers: { Range: range } });
if (next) {
  const metadata: HttpRangeResponse = { status: 206, headers: { get: (name: string) => name === 'content-range' ? 'bytes 3-6/10' : null } };
  assertHttpRangeResponse(next, metadata);
  const response = await fetch(url, { headers: { Range: next.range } });
  assertHttpRangeResponse(next, response, '"v1"');
}
const input: HttpRangeArtifactSourceOptions = {
  ...options, maxConcurrentRequests: 2, maxBufferedBytes: 7, request, expectedETag: '"v1"',
};
export const resumed: ArtifactStreamSource = createHttpRangeArtifactSource(input);
export const original: ArtifactStreamSource = createHttpRangeArtifactSource({
  byteLength: 3, segmentBytes: 2, maxConcurrentRequests: 1, maxBufferedBytes: 2, request,
});
