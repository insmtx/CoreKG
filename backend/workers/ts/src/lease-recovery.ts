export interface LeaseRecoveryOptions {
  recover: () => Promise<number>;
  intervalMs: number;
  onError?: (error: unknown) => void;
}

/** Runs lease recovery immediately and on an interval, never overlapping itself. */
export function startLeaseRecovery(options: LeaseRecoveryOptions): () => void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) {
      return;
    }
    running = true;
    try {
      await options.recover();
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), options.intervalMs);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
