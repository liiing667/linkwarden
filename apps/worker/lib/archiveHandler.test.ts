import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright";
import archiveHandler from "./archiveHandler";
import { prisma } from "@linkwarden/prisma";
import handleArchivePreview from "./preservationScheme/handleArchivePreview";
import handleReadability from "./preservationScheme/handleReadability";
import handleMonolith from "./preservationScheme/handleMonolith";
import {
  handleScreenshot,
  handlePdf,
} from "./preservationScheme/handleScreenshotAndPdf";

// The orchestration under test is exercised with a stand-in browser and
// mocked storage/handlers; only the submission bookkeeping is real.
vi.mock("@linkwarden/prisma", () => ({
  prisma: {
    link: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@linkwarden/filesystem", () => ({
  createFolder: vi.fn(),
  readFile: vi.fn(async () => ({
    contentType: "text/html",
    file: "<html><body>archived monolith</body></html>",
  })),
  removeFiles: vi.fn(async () => {}),
}));

vi.mock("@linkwarden/lib/ssrf", () => ({
  assertUrlIsSafeForServerSideFetch: vi.fn(async () => {}),
  UnsafeUrlError: class UnsafeUrlError extends Error {},
}));

vi.mock("./fetchHeaders", () => ({
  default: vi.fn(async () => new Headers({ "content-type": "text/html" })),
}));

vi.mock("./protectPageRequests", () => ({ default: vi.fn(async () => {}) }));
vi.mock("./browser", () => ({ getDefaultContextOptions: () => ({}) }));
vi.mock("./preservationScheme/sendToWayback", () => ({
  default: vi.fn(async () => {}),
}));
vi.mock("./preservationScheme/imageHandler", () => ({ default: vi.fn() }));
vi.mock("./preservationScheme/pdfHandler", () => ({ default: vi.fn() }));
vi.mock("./preservationScheme/handleArchivePreview", () => ({
  default: vi.fn(),
}));
vi.mock("./preservationScheme/handleReadability", () => ({ default: vi.fn() }));
vi.mock("./preservationScheme/handleMonolith", () => ({ default: vi.fn() }));
vi.mock("./preservationScheme/handleScreenshotAndPdf", () => ({
  autoScrollPage: vi.fn(async () => {}),
  handleScreenshot: vi.fn(),
  handlePdf: vi.fn(),
  default: vi.fn(),
}));

type DbLink = Record<string, any>;

const makeDbLink = (over: Partial<DbLink> = {}): DbLink => ({
  id: 101,
  url: "https://example.com/article",
  collectionId: 7,
  type: "url",
  preview: null,
  image: null,
  pdf: null,
  readable: null,
  monolith: null,
  lastPreserved: null,
  preservation: null,
  ...over,
});

const makeInputLink = (over: Record<string, any> = {}) =>
  ({
    id: 101,
    url: "https://example.com/article",
    collectionId: 7,
    tags: [],
    collection: {
      id: 7,
      owner: {
        id: 3,
        archiveAsScreenshot: true,
        archiveAsMonolith: true,
        archiveAsPDF: false,
        archiveAsReadable: true,
        archiveAsWaybackMachine: false,
      },
    },
    ...over,
  }) as any;

const makeBrowser = (pageOverrides: Record<string, any> = {}) => {
  const page = {
    goto: vi.fn(async () => {}),
    setContent: vi.fn(async () => {}),
    content: vi.fn(
      async () =>
        `<html><head><meta name="description" content="a description"></head><body><article><p>Hello article body.</p></article></body></html>`
    ),
    evaluate: vi.fn(async () => undefined),
    ...pageOverrides,
  };
  const context = {
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => {}),
  };
  const browser = {
    newContext: vi.fn(async () => context),
  } as unknown as Browser;
  return { browser, page, context };
};

const lastPreservationUpdate = () => {
  const calls = vi.mocked(prisma.link.update).mock.calls;
  for (let i = calls.length - 1; i >= 0; i--) {
    if (calls[i][0].data?.preservation !== undefined) return calls[i][0];
  }
  throw new Error("No update carrying a preservation submission was found");
};

describe("archiveHandler submission outcomes", () => {
  let db: DbLink;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    db = makeDbLink();
    vi.mocked(prisma.link.findUnique).mockImplementation(async () => db);
    vi.mocked(prisma.link.update).mockImplementation(async ({ data }) => {
      // Prisma treats `undefined` as "do not update this column".
      for (const [key, value] of Object.entries(data)) {
        if (value !== undefined) db[key] = value;
      }
      return db;
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps successful formats usable and records a reason when the screenshot fails", async () => {
    // The successful handlers persist their columns exactly like the real ones.
    vi.mocked(handleArchivePreview).mockImplementation(async (link: any) => {
      const path = `archives/preview/${link.collectionId}/${link.id}.jpeg`;
      await prisma.link.update({
        where: { id: link.id },
        data: { preview: path },
      });
      return path;
    });
    vi.mocked(handleReadability).mockImplementation(
      async (_content: string, link: any) => {
        const path = `archives/${link.collectionId}/${link.id}_readability.json`;
        await prisma.link.update({
          where: { id: link.id },
          data: { readable: path, textContent: "Hello article body." },
        });
        return path;
      }
    );
    vi.mocked(handleMonolith).mockImplementation(async (link: any) => {
      const path = `archives/${link.collectionId}/${link.id}.html`;
      await prisma.link.update({
        where: { id: link.id },
        data: { monolith: path },
      });
      return path;
    });
    vi.mocked(handleScreenshot).mockRejectedValue(new Error("screenshot boom"));
    vi.mocked(handlePdf).mockResolvedValue("archives/7/101.pdf");

    const { browser } = makeBrowser();

    // The screenshot failure is isolated: the run resolves instead of aborting.
    await expect(
      archiveHandler(makeInputLink(), browser)
    ).resolves.toBeUndefined();

    const update = lastPreservationUpdate();
    const submission = update.data.preservation;

    expect(submission.version).toBe(1);
    expect(submission.state).toBe("partial");
    expect(submission.formats.preview.state).toBe("success");
    expect(submission.formats.readable.state).toBe("success");
    expect(submission.formats.readable.path).toBe(
      "archives/7/101_readability.json"
    );
    expect(submission.formats.monolith.state).toBe("success");
    expect(submission.formats.monolith.path).toBe("archives/7/101.html");
    // The failed format carries an understandable reason and the legacy marker.
    expect(submission.formats.image.state).toBe("failed");
    expect(submission.formats.image.error).toContain("screenshot boom");
    expect(update.data.image).toBe("unavailable");
    // PDF was not requested by this owner's settings.
    expect(submission.formats.pdf.state).toBe("skipped");
    // The link is finalized in the same submission update.
    expect(update.data.lastPreserved).toBeTruthy();
    expect(update.data.indexVersion).toBeNull();
    // Successful artifacts remain recorded on the row.
    expect(db.readable).toBe("archives/7/101_readability.json");
    expect(db.monolith).toBe("archives/7/101.html");
    expect(db.preview).toBe("archives/preview/7/101.jpeg");
    expect(db.image).toBe("unavailable");
  });

  it("retries only missing formats and reuses formats that already succeeded", async () => {
    const existing = {
      preview: "archives/preview/7/101.jpeg",
      readable: "archives/7/101_readability.json",
      monolith: "archives/7/101.html",
    };
    db = makeDbLink(existing);

    vi.mocked(handleScreenshot).mockImplementation(async (link: any) => {
      const path = `archives/${link.collectionId}/${link.id}.jpeg`;
      await prisma.link.update({
        where: { id: link.id },
        data: { image: path },
      });
      return path;
    });

    const { browser } = makeBrowser();
    const retryLink = makeInputLink({ ...existing, image: null, pdf: null });

    await archiveHandler(retryLink, browser);

    // Already-preserved formats are not produced again.
    expect(handleArchivePreview).not.toHaveBeenCalled();
    expect(handleReadability).not.toHaveBeenCalled();
    expect(handleMonolith).not.toHaveBeenCalled();
    expect(handleScreenshot).toHaveBeenCalledTimes(1);

    const update = lastPreservationUpdate();
    const submission = update.data.preservation;
    expect(submission.state).toBe("complete");
    expect(submission.formats.preview).toMatchObject({
      state: "success",
      path: existing.preview,
    });
    expect(submission.formats.readable).toMatchObject({
      state: "success",
      path: existing.readable,
    });
    expect(submission.formats.monolith).toMatchObject({
      state: "success",
      path: existing.monolith,
    });
    expect(submission.formats.image.state).toBe("success");
    // Successful columns are not overwritten with the unavailable marker.
    expect(update.data.readable).toBeUndefined();
    expect(update.data.monolith).toBeUndefined();
    expect(update.data.preview).toBeUndefined();
    expect(db.image).toBe("archives/7/101.jpeg");
  });

  it("records a failed submission with reasons when page navigation aborts the run", async () => {
    const { browser } = makeBrowser({
      goto: vi.fn(async () => {
        throw new Error("goto boom: net::ERR_CONNECTION_REFUSED");
      }),
    });

    await expect(archiveHandler(makeInputLink(), browser)).rejects.toThrow(
      "goto boom"
    );

    const update = lastPreservationUpdate();
    const submission = update.data.preservation;
    expect(submission.state).toBe("failed");
    expect(submission.error).toContain("goto boom");
    // Every requested format is resolved as failed in the same record.
    for (const key of ["preview", "image", "readable", "monolith"] as const) {
      expect(submission.formats[key]?.state).toBe("failed");
      expect(submission.formats[key]?.error).toBeTruthy();
    }
    expect(update.data.lastPreserved).toBeTruthy();
  });

  it("writes an understandable failed submission when preservation is disabled", async () => {
    vi.stubEnv("DISABLE_PRESERVATION", "true");
    const { browser } = makeBrowser();

    await archiveHandler(makeInputLink(), browser);

    const update = lastPreservationUpdate();
    const submission = update.data.preservation;
    expect(submission.state).toBe("failed");
    expect(submission.error).toContain("disabled");
    expect(update.data.image).toBe("unavailable");
    expect(update.data.readable).toBe("unavailable");
    // No browser is launched for a disabled run.
    expect(browser.newContext).not.toHaveBeenCalled();
  });
});
