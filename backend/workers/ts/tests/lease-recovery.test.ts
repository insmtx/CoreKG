import { afterEach, describe, expect, it, vi } from "vitest";
import { startLeaseRecovery } from "../src/lease-recovery.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("startLeaseRecovery", () => {
  it("runs immediately, skips overlapping ticks, and stops cleanly", async () => {
    vi.useFakeTimers();
    let calls = 0;
    let release: (() => void) | undefined;
    const recover = () => {
      calls += 1;
      if (calls > 1) {
        return Promise.resolve(0);
      }
      return new Promise<number>((resolve) => {
        release = () => resolve(0);
      });
    };

    const stop = startLeaseRecovery({ recover, intervalMs: 1_000 });
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toBe(1);

    release?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);

    stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toBe(2);
  });

  it("reports errors and keeps scheduling", async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    let calls = 0;
    const stop = startLeaseRecovery({
      recover: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("db down");
        }
        return 0;
      },
      intervalMs: 1_000,
      onError: (error) => errors.push(error),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    stop();
  });
});
