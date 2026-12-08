import { describe, expect, it } from "vitest";
import { REDIS_ALERT_RATIO, redisMemory } from "./redis-memory.js";

describe("redisMemory", () => {
  it("reads used memory against maxmemory", () => {
    const info = "# Memory\r\nused_memory:71303168\r\nused_memory_human:68.00M\r\nmaxmemory:83886080\r\n";
    const memory = redisMemory(info);
    expect(memory).toMatchObject({ usedBytes: 71_303_168, maxBytes: 83_886_080 });
    expect((memory?.ratio ?? 0) > REDIS_ALERT_RATIO).toBe(true);
  });

  it("says nothing without a limit", () => {
    expect(redisMemory("used_memory:1000\r\nmaxmemory:0\r\n")).toBeNull();
    expect(redisMemory("")).toBeNull();
  });
});
