import { describe, expect, it } from "vitest";
import type { BulkLinkUpdateItemResult } from "@linkwarden/types/global";
import {
  countSuccessfulResults,
  emptyBulkEditResults,
  failedResultIds,
  mergeBulkEditResults,
  successfulResultIds,
} from "./bulkEditResults";

const ok = (id: number): BulkLinkUpdateItemResult => ({
  id,
  name: `link ${id}`,
  url: `https://example.com/${id}`,
  success: true,
  status: 200,
});

const denied = (id: number): BulkLinkUpdateItemResult => ({
  id,
  name: `link ${id}`,
  url: `https://example.com/${id}`,
  success: false,
  status: 401,
  message: "You can't move a link to/from a collection you don't own.",
});

describe("bulkEditResults", () => {
  it("starts empty", () => {
    const state = emptyBulkEditResults();
    expect(state.order).toEqual([]);
    expect(failedResultIds(state)).toEqual([]);
    expect(countSuccessfulResults(state)).toBe(0);
  });

  it("merges a mixed batch while preserving first-seen order", () => {
    const state = mergeBulkEditResults(emptyBulkEditResults(), [
      ok(1),
      denied(2),
      ok(3),
    ]);

    expect(state.order).toEqual([1, 2, 3]);
    expect(
      successfulResultIds(state.order.map((id) => state.byId[id]))
    ).toEqual([1, 3]);
    expect(failedResultIds(state)).toEqual([2]);
    expect(countSuccessfulResults(state)).toBe(2);
  });

  it("retrying failed links overwrites their outcome and keeps earlier successes", () => {
    let state = mergeBulkEditResults(emptyBulkEditResults(), [
      ok(1),
      denied(2),
    ]);

    // The retry only carries the failed item; it now succeeds.
    state = mergeBulkEditResults(state, [ok(2)]);

    expect(state.order).toEqual([1, 2]);
    expect(state.byId[2].success).toBe(true);
    expect(failedResultIds(state)).toEqual([]);
    expect(countSuccessfulResults(state)).toBe(2);
    expect(
      successfulResultIds(state.order.map((id) => state.byId[id]))
    ).toEqual([1, 2]);
  });

  it("keeps a still-failing retried item as failed", () => {
    let state = mergeBulkEditResults(emptyBulkEditResults(), [denied(2)]);
    state = mergeBulkEditResults(state, [denied(2)]);

    expect(state.order).toEqual([2]);
    expect(failedResultIds(state)).toEqual([2]);
    expect(countSuccessfulResults(state)).toBe(0);
    expect(state.byId[2].status).toBe(401);
  });
});
