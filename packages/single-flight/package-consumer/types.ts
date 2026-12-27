import { createSingleFlight, type SingleFlight, type SingleFlightLease } from '@openge/forge-single-flight';

const flights: SingleFlight<string, number> = createSingleFlight(async (key: string, signal) => {
  signal.throwIfAborted();
  return key.length;
});

export async function read(key: string, signal: AbortSignal) {
  const lease: SingleFlightLease<number> = flights.acquire(key);
  try {
    const result: Promise<number> = lease.wait(signal);
    return await result;
  } finally {
    const cancelled: boolean = lease.release();
    const settled: Promise<void> = lease.settled;
    if (cancelled) await settled;
  }
}
