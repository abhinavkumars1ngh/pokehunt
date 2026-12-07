import { monitorEventLoopDelay } from "node:perf_hooks";

const MAX_LATENCY_SAMPLES = 1000;

class MetricsRegistry {
  private latencies: number[] = [];
  private routeLatencies = new Map<string, number[]>();
  private statusCounts: Record<string, number> = {};
  private routeCounts: Record<string, number> = {};
  private totalRequests = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private idempotentReplays = 0;
  private rateLimited = 0;
  private startedAt = Date.now();
  private elMonitor = monitorEventLoopDelay({ resolution: 20 });

  constructor() {
    this.elMonitor.enable();
  }

  recordRequest(route: string, status: number, durationMs: number) {
    this.totalRequests++;
    this.statusCounts[String(status)] =
      (this.statusCounts[String(status)] || 0) + 1;
    this.routeCounts[route] = (this.routeCounts[route] || 0) + 1;
    if (status === 429) this.rateLimited++;
    if (this.latencies.length >= MAX_LATENCY_SAMPLES) {
      this.latencies.shift();
    }
    this.latencies.push(durationMs);
    let rArr = this.routeLatencies.get(route);
    if (!rArr) {
      if (this.routeLatencies.size >= 60) {
        const oldest = this.routeLatencies.keys().next().value;
        if (oldest !== undefined) this.routeLatencies.delete(oldest);
      }
      rArr = [];
      this.routeLatencies.set(route, rArr);
    }
    if (rArr.length >= 250) rArr.shift();
    rArr.push(durationMs);
  }

  recordCacheHit() {
    this.cacheHits++;
  }

  recordCacheMiss() {
    this.cacheMisses++;
  }

  recordIdempotentReplay() {
    this.idempotentReplays++;
  }

  snapshot() {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const pct = (p: number) =>
      sorted.length
        ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] * 10) / 10
        : 0;
    const mem = process.memoryUsage();
    const cacheTotal = this.cacheHits + this.cacheMisses;
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      totalRequests: this.totalRequests,
      statusCounts: { ...this.statusCounts },
      rateLimited: this.rateLimited,
      idempotentReplays: this.idempotentReplays,
      latencyMs: {
        samples: sorted.length,
        p50: pct(0.5),
        p95: pct(0.95),
        p99: pct(0.99),
      },
      cache: {
        hits: this.cacheHits,
        misses: this.cacheMisses,
        hitRate: cacheTotal > 0 ? Math.round((this.cacheHits / cacheTotal) * 1000) / 1000 : 0,
      },
      eventLoopLagMs: {
        mean: Math.round((this.elMonitor.mean / 1e6) * 100) / 100,
        p95: Math.round((this.elMonitor.percentile(95) / 1e6) * 100) / 100,
        p99: Math.round((this.elMonitor.percentile(99) / 1e6) * 100) / 100,
      },
      memoryMb: {
        rss: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsed: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        heapTotal: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
      },
      topRoutes: Object.entries(this.routeCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
      routeLatencyMs: Object.fromEntries(
        Array.from(this.routeLatencies.entries())
          .sort((a, b) => (this.routeCounts[b[0]] || 0) - (this.routeCounts[a[0]] || 0))
          .slice(0, 15)
          .map(([r, arr]) => {
            const rs = [...arr].sort((a, b) => a - b);
            const rp = (p: number) =>
              rs.length
                ? Math.round(rs[Math.min(rs.length - 1, Math.floor(rs.length * p))] * 10) / 10
                : 0;
            return [
              r,
              {
                count: this.routeCounts[r] || rs.length,
                p50: rp(0.5),
                p95: rp(0.95),
                p99: rp(0.99),
              },
            ];
          }),
      ),
    };
  }
}

const globalMetrics = globalThis as unknown as {
  pokehuntMetrics?: MetricsRegistry;
};
export const metrics =
  globalMetrics.pokehuntMetrics ?? new MetricsRegistry();
if (process.env.NODE_ENV !== "production") {
  globalMetrics.pokehuntMetrics = metrics;
}

type CacheEntry<T> = {
  value: T;
  expiresAt: number;
};

/**
 * Bounded in-memory TTL cache with singleflight request coalescing
 * to prevent cache stampedes on shared public/event reads.
 */
export class CoalescingCache {
  private entries = new Map<string, CacheEntry<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();

  constructor(private maxEntries = 200) {}

  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      metrics.recordCacheHit();
      return cached.value as T;
    }
    const existing = this.inflight.get(key);
    if (existing) {
      metrics.recordCacheHit();
      return existing as Promise<T>;
    }
    metrics.recordCacheMiss();
    const pending = loader()
      .then((value) => {
        if (this.entries.size >= this.maxEntries) {
          const oldestKey = this.entries.keys().next().value;
          if (oldestKey !== undefined) this.entries.delete(oldestKey);
        }
        this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, pending);
    return pending;
  }

  invalidate(prefix?: string) {
    if (!prefix) {
      this.entries.clear();
      return;
    }
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  size() {
    return this.entries.size;
  }
}

const globalCache = globalThis as unknown as {
  pokehuntSharedCache?: CoalescingCache;
};
export const sharedCache =
  globalCache.pokehuntSharedCache ?? new CoalescingCache(250);
if (process.env.NODE_ENV !== "production") {
  globalCache.pokehuntSharedCache = sharedCache;
}
