import type {
  EntityOperationRepository,
  EntityOperationScope,
  EntityOperationTransactions,
} from "../../src/application/entity-operation-ports.js";

/** Wraps the transaction scope for fault/race injection. */
export function proxyScope(
  real: EntityOperationTransactions,
  wrap: (scope: EntityOperationScope) => EntityOperationScope,
): EntityOperationTransactions {
  return {
    run: (fn, options) => real.run((scope) => fn(wrap(scope)), options),
  };
}

/** Wraps only the transaction-bound operations repository. */
export function proxyOperations(
  real: EntityOperationTransactions,
  wrap: (operations: EntityOperationRepository) => EntityOperationRepository,
): EntityOperationTransactions {
  return proxyScope(real, (scope) => ({ ...scope, operations: wrap(scope.operations) }));
}

/** Method-level overrides on a real repository; everything else passes through. */
export function override<T extends object>(target: T, overrides: Partial<T>): T {
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop as keyof T];
      }
      return Reflect.get(t, prop, receiver);
    },
  });
}
