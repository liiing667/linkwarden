import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "./index";
import verifyUser from "@/lib/api/verifyUser";
import getPermission from "@/lib/api/getPermission";
import isValidUrl from "@/lib/shared/isValidUrl";
import { prisma } from "@linkwarden/prisma";
import { Prisma } from "@linkwarden/prisma/client";

vi.mock("@/lib/api/verifyUser", () => ({ default: vi.fn() }));
vi.mock("@/lib/api/getPermission", () => ({ default: vi.fn() }));
vi.mock("@/lib/shared/isValidUrl", () => ({ default: vi.fn() }));
vi.mock("@linkwarden/prisma", () => ({
  prisma: {
    link: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));
vi.mock("@linkwarden/prisma/client", () => ({
  Prisma: { DbNull: "DB_NULL_SENTINEL" },
}));

const createMockResponse = () => {
  const state = {
    statusCode: 200,
    jsonBody: undefined as any,
  };

  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(body: any) {
      state.jsonBody = body;
      return res;
    },
  };

  return { res: res as any, state };
};

const mixedStateLink = {
  id: 10,
  url: "https://example.com/article",
  collectionId: 5,
  collection: { id: 5, owner: { id: 1 } },
  preview: "archives/preview/5/10.jpeg",
  image: "unavailable",
  pdf: null,
  readable: "archives/5/10_readability.json",
  monolith: "archives/5/10.html",
};

describe("PUT /api/v1/links/[id]/archive (incremental retry)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_DEMO", "");
    vi.mocked(verifyUser).mockResolvedValue({ id: 1 } as any);
    vi.mocked(isValidUrl).mockReturnValue(true);
    vi.mocked(prisma.link.update).mockResolvedValue(mixedStateLink as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("re-queues only formats without a stored file and keeps successful columns", async () => {
    vi.mocked(getPermission).mockResolvedValue({
      ownerId: 1,
      members: [],
    } as any);
    vi.mocked(prisma.link.findUnique).mockResolvedValue(mixedStateLink as any);

    const { res, state } = createMockResponse();
    await handler(
      { method: "PUT", query: { id: "10" }, headers: {} } as any,
      res
    );

    expect(state.statusCode).toBe(200);
    expect(state.jsonBody.response).toBe("Link is being archived.");
    expect(state.jsonBody.retriedFormats).toEqual(
      expect.arrayContaining(["image", "pdf"])
    );
    expect(state.jsonBody.retriedFormats).not.toContain("readable");
    expect(state.jsonBody.retriedFormats).not.toContain("monolith");
    expect(state.jsonBody.retriedFormats).not.toContain("preview");

    const data = vi.mocked(prisma.link.update).mock.calls[0][0].data;
    // Failed/missing formats are reset to null so the worker re-runs them.
    expect(data.image).toBeNull();
    expect(data.pdf).toBeNull();
    // Successful formats must not be wiped.
    expect(data.readable).toBeUndefined();
    expect(data.monolith).toBeUndefined();
    expect(data.preview).toBeUndefined();
    // The link is back in the queue and the old submission record is cleared.
    expect(data.lastPreserved).toBeNull();
    expect(data.indexVersion).toBeNull();
    expect(data.preservation).toBe(Prisma.DbNull);
  });

  it("returns 401 when the user cannot update the collection", async () => {
    vi.mocked(getPermission).mockResolvedValue({
      ownerId: 2,
      members: [{ userId: 9, canUpdate: false }],
    } as any);
    vi.mocked(prisma.link.findUnique).mockResolvedValue(mixedStateLink as any);

    const { res, state } = createMockResponse();
    await handler(
      { method: "PUT", query: { id: "10" }, headers: {} } as any,
      res
    );

    expect(state.statusCode).toBe(401);
    expect(state.jsonBody.response).toBe("Permission denied.");
    expect(prisma.link.update).not.toHaveBeenCalled();
  });

  it("is disabled in demo mode", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO", "true");
    vi.mocked(getPermission).mockResolvedValue({
      ownerId: 1,
      members: [],
    } as any);
    vi.mocked(prisma.link.findUnique).mockResolvedValue(mixedStateLink as any);

    const { res, state } = createMockResponse();
    await handler(
      { method: "PUT", query: { id: "10" }, headers: {} } as any,
      res
    );

    expect(state.statusCode).toBe(400);
    expect(prisma.link.update).not.toHaveBeenCalled();
  });

  it("does not re-queue an invalid URL", async () => {
    vi.mocked(getPermission).mockResolvedValue({
      ownerId: 1,
      members: [],
    } as any);
    vi.mocked(isValidUrl).mockReturnValue(false);
    vi.mocked(prisma.link.findUnique).mockResolvedValue(mixedStateLink as any);

    const { res, state } = createMockResponse();
    await handler(
      { method: "PUT", query: { id: "10" }, headers: {} } as any,
      res
    );

    expect(state.statusCode).toBe(200);
    expect(state.jsonBody.response).toBe("Invalid URL.");
    expect(prisma.link.update).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown link", async () => {
    vi.mocked(verifyUser).mockResolvedValue({ id: 1 } as any);
    vi.mocked(prisma.link.findUnique).mockResolvedValue(null as any);

    const { res, state } = createMockResponse();
    await handler(
      { method: "PUT", query: { id: "999" }, headers: {} } as any,
      res
    );

    expect(state.statusCode).toBe(404);
    expect(state.jsonBody.response).toBe("Link not found.");
  });
});
