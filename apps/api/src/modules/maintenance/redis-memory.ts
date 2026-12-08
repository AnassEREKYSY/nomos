/** Redis memory as INFO reports it, and how full it is against its maxmemory. null without a limit. */
export function redisMemory(info: string): { usedBytes: number; maxBytes: number; ratio: number } | null {
  const field = (name: string) => {
    const match = new RegExp(`^${name}:(\\d+)`, "m").exec(info);
    return match ? Number(match[1]) : null;
  };
  const usedBytes = field("used_memory");
  const maxBytes = field("maxmemory");
  if (usedBytes === null || !maxBytes) return null;
  return { usedBytes, maxBytes, ratio: usedBytes / maxBytes };
}

/**
 * Past this share of maxmemory, Redis is close to refusing writes: it runs with noeviction (BullMQ needs it), so a
 * full Redis stops the reminders schedule and the rate-limit counters rather than dropping data silently.
 */
export const REDIS_ALERT_RATIO = 0.8;
