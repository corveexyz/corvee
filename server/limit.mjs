// Fixed-window per-key rate limiter (in memory). take(key) -> true when the request may pass.
export function createLimiter({ max, windowMs }) {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
  }, windowMs);
  sweep.unref?.();
  return {
    take(key) {
      const now = Date.now();
      const h = hits.get(key);
      if (!h || now - h.start > windowMs) {
        hits.set(key, { start: now, n: 1 });
        return true;
      }
      h.n++;
      return h.n <= max;
    },
  };
}
