import { describe, expect, it } from "vitest";
import type { Db, Job, JobQueue, SubmitJobInput, SubmitJobResult } from "@corekg/framework";
import {
  createResolutionEnqueuer,
  RESOLVE_JOB_TYPE,
  RESOLVE_QUEUE,
} from "../src/application/resolution-enqueuer.js";

/** In-memory job store keyed by idempotency key, seeded with prior statuses. */
function fakeJobs(initial: Record<string, Job["status"]> = {}) {
  const keys = new Map<string, Job["status"]>(Object.entries(initial));
  const attempts: string[] = [];
  const jobs = {
    async submit(input: SubmitJobInput): Promise<SubmitJobResult> {
      const key = input.idempotencyKey ?? "";
      attempts.push(key);
      const status = keys.get(key);
      if (status === undefined) {
        keys.set(key, "pending");
        return { created: true, job: { status: "pending" } as Job };
      }
      return { created: false, job: { status } as Job };
    },
  } as unknown as JobQueue;
  return { jobs, attempts, keys };
}

const input = { orgId: 1, namespaceId: 2, graphId: 5, entityId: 7 };
const base = "resolve:5:7:async";

function makeEnqueuer(initial: Record<string, Job["status"]> = {}) {
  const fake = fakeJobs(initial);
  return { ...fake, enqueuer: createResolutionEnqueuer({} as unknown as Db, { jobs: fake.jobs }) };
}

describe("resolution enqueuer generation keys", () => {
  it("first trigger creates the base key with queue/type/payload", async () => {
    const { enqueuer, attempts, keys } = makeEnqueuer();
    await expect(enqueuer.submit(input)).resolves.toEqual({ created: true });
    expect(attempts).toEqual([base]);
    expect(keys.get(base)).toBe("pending");
  });

  it("dedupes while a prior job is active", async () => {
    for (const status of ["pending", "running", "retrying"] as const) {
      const { enqueuer, attempts } = makeEnqueuer({ [base]: status });
      await expect(enqueuer.submit(input)).resolves.toEqual({ created: false });
      expect(attempts).toEqual([base]);
    }
  });

  it("versions the key after a terminal job instead of disabling re-trigger", async () => {
    const { enqueuer, attempts } = makeEnqueuer({ [base]: "succeeded" });
    await expect(enqueuer.submit(input)).resolves.toEqual({ created: true });
    expect(attempts).toEqual([base, `${base}#2`]);
  });

  it("walks past every terminal generation", async () => {
    const { enqueuer, attempts } = makeEnqueuer({
      [base]: "succeeded",
      [`${base}#2`]: "dead_letter",
      [`${base}#3`]: "canceled",
    });
    await expect(enqueuer.submit(input)).resolves.toEqual({ created: true });
    expect(attempts).toEqual([base, `${base}#2`, `${base}#3`, `${base}#4`]);
  });

  it("racing callers dedupe on the generation the winner created", async () => {
    // The winner already created #2 (pending); the loser must not create #3.
    const { enqueuer, attempts } = makeEnqueuer({ [base]: "failed", [`${base}#2`]: "pending" });
    await expect(enqueuer.submit(input)).resolves.toEqual({ created: false });
    expect(attempts).toEqual([base, `${base}#2`]);
  });

  it("fails loudly when generations are exhausted", async () => {
    const keys: Record<string, Job["status"]> = {};
    keys[base] = "succeeded";
    for (let n = 2; n <= 100; n += 1) keys[`${base}#${n}`] = "succeeded";
    const { enqueuer, attempts } = makeEnqueuer(keys);
    await expect(enqueuer.submit(input)).rejects.toThrow(/generation/);
    expect(attempts).toHaveLength(100);
  });

  it("keeps queue and job type constants stable", () => {
    expect(RESOLVE_QUEUE).toBe("resolve");
    expect(RESOLVE_JOB_TYPE).toBe("graph.resolve");
  });
});
