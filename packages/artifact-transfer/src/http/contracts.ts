export interface HttpRangeRequest {
  readonly index: number;
  readonly range: string;
  readonly signal: AbortSignal;
}

export interface HttpRangeArtifactSourceOptions {
  readonly byteLength: number;
  readonly segmentBytes: number;
  readonly maxConcurrentRequests: number;
  readonly maxBufferedBytes: number;
  readonly segmentSha256?: readonly string[];
  request(input: HttpRangeRequest): Promise<Response>;
}
