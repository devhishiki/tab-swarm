export interface PeerRateLimiterOptions {
  maxEvents: number;
  windowMs: number;
  nowMs?: () => number;
}

export interface PeerRateLimiter {
  allow(peerId: string): boolean;
  forget(peerId: string): void;
  clear(): void;
}

export function createPeerInputRateLimiter(
  options: PeerRateLimiterOptions,
): PeerRateLimiter {
  const { maxEvents, windowMs } = options;
  if (!Number.isInteger(maxEvents) || maxEvents < 1) {
    throw new Error("maxEvents must be a positive integer.");
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error("windowMs must be positive.");
  }

  const nowMs = options.nowMs ?? (() => Date.now());
  const counters = new Map<string, { count: number; windowStart: number }>();

  return {
    allow(peerId: string): boolean {
      const now = nowMs();
      const entry = counters.get(peerId);
      if (!entry || now - entry.windowStart >= windowMs) {
        counters.set(peerId, { count: 1, windowStart: now });
        return true;
      }
      if (entry.count >= maxEvents) {
        return false;
      }
      entry.count += 1;
      return true;
    },

    forget(peerId: string): void {
      counters.delete(peerId);
    },

    clear(): void {
      counters.clear();
    },
  };
}
