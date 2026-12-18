/**
 * Test-only trusted scoped execution -> assignment binding store for the isolated acceptance
 * rehearsal. Never imported by production code.
 *
 * A binding pins the Platform execution scope (customer, job, execution, definition revision,
 * mapped site/destination, original claim owner/attempt) to the provider run id and the validated
 * expected assignment that the rehearsal is allowed to read. Records are copied and deep-frozen on
 * insert, and reads are exact scoped lookups with no latest/first fallback. Returning a frozen copy
 * prevents callers from mutating stored state between the claim fence and completion/reconciliation.
 */
import type { MarketIntelligenceExpectedAssignment } from "@/lib/market-intelligence";

export type IsolatedExecutionBindingScope = {
  customerId: string;
  jobId: string;
  executionId: string;
  definitionRevision: number;
  /** The job's mapped destination reference; must equal the expected assignment site. */
  siteId: string;
  /** Provider research run id pinned independently of the expected assignment payload. */
  providerRunId: string;
  /** Original manual claim owner at dispatch; an authoritative re-lease must change it. */
  originalLeaseOwner: string;
  /** Original manual claim attempt at dispatch; an authoritative re-lease must advance it. */
  originalAttempt: number;
};

export type IsolatedExecutionAssignmentBinding = {
  scope: IsolatedExecutionBindingScope;
  expectedAssignment: MarketIntelligenceExpectedAssignment;
};

export type IsolatedExecutionBindingKey = {
  customerId: string;
  jobId: string;
  executionId: string;
  definitionRevision: number;
};

export type IsolatedExecutionAssignmentStore = {
  read(key: IsolatedExecutionBindingKey): Promise<IsolatedExecutionAssignmentBinding | null>;
};

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function cloneAndFreeze<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}

function keyOf(scope: IsolatedExecutionBindingKey): string {
  return JSON.stringify([
    scope.customerId,
    scope.jobId,
    scope.executionId,
    scope.definitionRevision,
  ]);
}

export function createIsolatedExecutionAssignmentStore(
  bindings: readonly IsolatedExecutionAssignmentBinding[],
): IsolatedExecutionAssignmentStore {
  const byKey = new Map<string, IsolatedExecutionAssignmentBinding>();
  for (const binding of bindings) {
    const key = keyOf(binding.scope);
    if (byKey.has(key)) throw new Error("duplicate isolated execution assignment binding");
    byKey.set(key, cloneAndFreeze(binding));
  }
  return {
    async read(key) {
      const found = byKey.get(keyOf(key));
      return found ? cloneAndFreeze(found) : null;
    },
  };
}
