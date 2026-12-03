import type { BulkLinkUpdateItemResult } from "@linkwarden/types/global";

// Accumulated per-link outcomes for one bulk-edit session. `order` keeps the
// first-seen order of every submitted link while `byId` always holds the latest
// result for that link (a retry overwrites the previous outcome).
export type BulkEditResultsState = {
  byId: Record<number, BulkLinkUpdateItemResult>;
  order: number[];
};

export const emptyBulkEditResults = (): BulkEditResultsState => ({
  byId: {},
  order: [],
});

export function mergeBulkEditResults(
  previous: BulkEditResultsState,
  results: BulkLinkUpdateItemResult[]
): BulkEditResultsState {
  const byId: Record<number, BulkLinkUpdateItemResult> = { ...previous.byId };
  const order = [...previous.order];

  for (const result of results) {
    byId[result.id] = result;
    if (!order.includes(result.id)) order.push(result.id);
  }

  return { byId, order };
}

// Only links the server confirmed as updated leave the selection.
export function successfulResultIds(
  results: BulkLinkUpdateItemResult[]
): number[] {
  return results.filter((result) => result.success).map((result) => result.id);
}

// Links that still need attention after the latest attempt (or an earlier one
// that was never retried).
export function failedResultIds(state: BulkEditResultsState): number[] {
  return state.order.filter((id) => !state.byId[id]?.success);
}

export function countSuccessfulResults(state: BulkEditResultsState): number {
  return state.order.filter((id) => state.byId[id]?.success).length;
}
