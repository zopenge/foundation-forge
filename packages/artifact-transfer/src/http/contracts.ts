export interface HttpRangeRequest {
  readonly index: number;
  readonly range: string;
  readonly signal: AbortSignal;
}

export interface HttpRangeOptions {
  readonly byteLength: number;
  readonly startOffset?: number;
  readonly segmentBytes: number;
}

export interface HttpRangePlan {
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly totalBytes: number;
  readonly range: string;
}

export interface HttpRangeResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
}

export interface HttpRangeArtifactSourceOptions extends HttpRangeOptions {
  readonly maxConcurrentRequests: number;
  readonly maxBufferedBytes: number;
  readonly expectedETag?: string;
  readonly segmentSha256?: readonly string[];
  request(input: HttpRangeRequest): Promise<Response>;
}
