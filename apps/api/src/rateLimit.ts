/** Simple sliding-window rate limiter shared by the geocode proxy. */
export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly windowMs: number,
    private readonly maxHits: number,
  ) {}

  allow(key: string, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((time) => now - time < this.windowMs);
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);

    // Keep the map from growing without bound on a long-running server.
    if (this.hits.size > 5000) {
      for (const [storedKey, times] of this.hits) {
        const last = times[times.length - 1];
        if (last === undefined || now - last > this.windowMs) this.hits.delete(storedKey);
      }
    }
    return true;
  }
}
