import type { PartsResolver } from "./word.ts";

export interface SubstitutionContext {
  boundaries: Map<number, number> | undefined;
  // The largest window end for which the grammar found no end; any window that ends sooner fails too.
  failures: Map<number, number> | undefined;
  wordParts: PartsResolver | undefined;
  embeddedParts: PartsResolver | undefined;
  arrayParts: PartsResolver | undefined;
}

// A nested script shares its parent's boundary caches, allocated on first use.
export function createSubstitutionContext(parent?: SubstitutionContext): SubstitutionContext {
  const boundaries = parent === undefined ? undefined : substitutionBoundaries(parent);
  const failures = parent === undefined ? undefined : substitutionFailures(parent);
  return { boundaries, failures, wordParts: undefined, embeddedParts: undefined, arrayParts: undefined };
}

export function substitutionBoundaries(context: SubstitutionContext): Map<number, number> {
  return context.boundaries ?? (context.boundaries = new Map());
}

export function substitutionFailures(context: SubstitutionContext): Map<number, number> {
  return context.failures ?? (context.failures = new Map());
}
