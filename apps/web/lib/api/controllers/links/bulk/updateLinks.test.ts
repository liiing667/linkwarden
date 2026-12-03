import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BulkUpdateLinksResponse } from "@linkwarden/types/global";
import updateLinks from "./updateLinks";
import updateLinkById from "../linkId/updateLinkById";
import { prisma } from "@linkwarden/prisma";
import { BulkUpdateLinksSchema } from "@linkwarden/lib/schemaValidation";

vi.mock("@linkwarden/prisma", () => ({
  prisma: {
    link: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("../linkId/updateLinkById", () => ({
  default: vi.fn(),
}));

const mockedFindMany = vi.mocked(prisma.link.findMany);
const mockedUpdateLinkById = vi.mocked(updateLinkById);

const dbLink = (id: number, collectionId = 10) => ({
  id,
  name: `Link ${id}`,
  url: `https://example.com/${id}`,
  description: null,
  icon: null,
  iconWeight: null,
  color: null,
  collectionId,
  collection: { id: collectionId, ownerId: 1 },
  tags: [{ name: "existing" }],
});

// The controller accepts the wire payload shape ({ name } tags); the Prisma Tag
// fields are irrelevant here because updateLinkById is mocked.
const newData: any = { collectionId: 20, tags: [{ name: "new-tag" }] };

const bodyOf = (result: {
  response: string | BulkUpdateLinksResponse;
  status: number;
}): BulkUpdateLinksResponse => result.response as BulkUpdateLinksResponse;

describe("updateLinks bulk controller", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns one successful result per link and status 200 when all succeed", async () => {
    mockedFindMany.mockResolvedValue([dbLink(1), dbLink(2), dbLink(3)] as any);
    mockedUpdateLinkById.mockResolvedValue({
      response: { id: 1 },
      status: 200,
    } as any);

    const result = await updateLinks(
      7,
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      false,
      newData
    );

    expect(result.status).toBe(200);
    expect(bodyOf(result)).toMatchObject({
      total: 3,
      succeeded: 3,
      failed: 0,
    });
    expect(bodyOf(result).results.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(bodyOf(result).results.every((r) => r.success)).toBe(true);
    expect(mockedUpdateLinkById).toHaveBeenCalledTimes(3);

    const firstCall = mockedUpdateLinkById.mock.calls[0];
    expect(firstCall[0]).toBe(7);
    expect(firstCall[1]).toBe(1);
    expect(firstCall[2].tags).toEqual([{ name: "new-tag" }]);
    expect(firstCall[2].collection.id).toBe(20);
  });

  it("reports per-link permission failures with reasons and returns 400 for a mixed batch", async () => {
    mockedFindMany.mockResolvedValue([dbLink(1), dbLink(2), dbLink(3)] as any);
    mockedUpdateLinkById.mockImplementation(async (_userId, linkId) => {
      if (linkId === 1) return { response: { id: 1 }, status: 200 } as any;
      if (linkId === 2)
        return {
          response: "You can't move a link to/from a collection you don't own.",
          status: 401,
        } as any;
      return { response: "Collection is not accessible.", status: 401 } as any;
    });

    const result = await updateLinks(
      7,
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      false,
      newData
    );

    expect(result.status).toBe(400);
    expect(bodyOf(result).succeeded).toBe(1);
    expect(bodyOf(result).failed).toBe(2);

    const byId = new Map(bodyOf(result).results.map((r) => [r.id, r]));
    expect(byId.get(1)).toMatchObject({ success: true, status: 200 });
    expect(byId.get(2)).toMatchObject({
      success: false,
      status: 401,
      message: "You can't move a link to/from a collection you don't own.",
    });
    expect(byId.get(3)?.message).toBe("Collection is not accessible.");
  });

  it("returns 400 with structured results when every link is rejected", async () => {
    mockedFindMany.mockResolvedValue([dbLink(1)] as any);
    mockedUpdateLinkById.mockResolvedValue({
      response: "Collection is not accessible.",
      status: 401,
    } as any);

    const result = await updateLinks(7, [{ id: 1 }], false, { tags: [] });

    expect(result.status).toBe(400);
    expect(bodyOf(result)).toMatchObject({
      total: 1,
      succeeded: 0,
      failed: 1,
    });
    expect(bodyOf(result).results[0]).toMatchObject({
      id: 1,
      success: false,
      status: 401,
    });
  });

  it("marks requested ids missing from the database as 404 failures", async () => {
    mockedFindMany.mockResolvedValue([dbLink(1)] as any);
    mockedUpdateLinkById.mockResolvedValue({
      response: { id: 1 },
      status: 200,
    } as any);

    const result = await updateLinks(7, [{ id: 1 }, { id: 999 }], false, {
      tags: [],
    });

    expect(result.status).toBe(400);
    const missing = bodyOf(result).results.find((r) => r.id === 999);
    expect(missing).toMatchObject({
      success: false,
      status: 404,
      message: "Link not found.",
    });
    expect(mockedUpdateLinkById).toHaveBeenCalledTimes(1);
  });

  it("continues the batch when a per-link update throws unexpectedly", async () => {
    mockedFindMany.mockResolvedValue([dbLink(1), dbLink(2)] as any);
    mockedUpdateLinkById.mockImplementation(async (_userId, linkId) => {
      if (linkId === 1) throw new Error("prisma connection lost");
      return { response: { id: 2 }, status: 200 } as any;
    });

    const result = await updateLinks(7, [{ id: 1 }, { id: 2 }], false, {
      tags: [],
    });

    expect(result.status).toBe(400);
    expect(bodyOf(result).results.find((r) => r.id === 1)).toMatchObject({
      success: false,
      status: 500,
      message: "prisma connection lost",
    });
    expect(bodyOf(result).results.find((r) => r.id === 2)?.success).toBe(true);
  });

  it("rejects an empty selection through the shared Zod schema", () => {
    const parsed = BulkUpdateLinksSchema.safeParse({
      links: [],
      removePreviousTags: false,
      newData: { tags: [] },
    });
    expect(parsed.success).toBe(false);
  });
});
