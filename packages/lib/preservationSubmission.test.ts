import { describe, expect, it } from "vitest";
import {
  buildPreservationSubmission,
  describePreservationFailure,
  formatKeyFromArchivedFormat,
  getFailedFormatKeys,
  getFormatFailureReason,
  getIncrementalRetryReset,
  getPreservationState,
  isArchivePath,
  readPreservationSubmission,
  type PreservationFormatResult,
} from "./preservationSubmission";
import { getArchivalFormatSettings } from "./archivalSettings";

const success = (path: string): PreservationFormatResult => ({
  state: "success",
  path,
  at: "2026-12-03T00:00:00.000Z",
});

const failed = (error: string): PreservationFormatResult => ({
  state: "failed",
  error,
  at: "2026-12-03T00:00:00.000Z",
});

describe("preservationSubmission", () => {
  it("recognizes archive paths and rejects the unavailable marker", () => {
    expect(isArchivePath("archives/7/1.jpeg")).toBe(true);
    expect(isArchivePath("archives/preview/7/1.jpeg")).toBe(true);
    expect(isArchivePath("unavailable")).toBe(false);
    expect(isArchivePath(null)).toBe(false);
    expect(isArchivePath(undefined)).toBe(false);
  });

  it("derives a partial state when one format fails and others succeed", () => {
    const submission = buildPreservationSubmission({
      id: "run-1",
      startedAt: "s",
      finishedAt: "f",
      outcomes: {
        preview: success("archives/preview/7/1.jpeg"),
        readable: success("archives/7/1_readability.json"),
        monolith: success("archives/7/1.html"),
        image: failed("screenshot boom"),
        pdf: { state: "skipped", at: "t" },
      },
    });

    expect(submission.state).toBe("partial");
    expect(submission.formats.image?.state).toBe("failed");
    expect(submission.formats.image?.error).toBe("screenshot boom");
    expect(readPreservationSubmission(submission)).toEqual(submission);
  });

  it("marks the submission complete when every attempted format succeeds", () => {
    const submission = buildPreservationSubmission({
      id: "run-2",
      startedAt: "s",
      finishedAt: "f",
      outcomes: {
        preview: success("archives/preview/7/1.jpeg"),
        image: success("archives/7/1.jpeg"),
        readable: success("archives/7/1_readability.json"),
        monolith: success("archives/7/1.html"),
        pdf: { state: "skipped", at: "t" },
      },
    });
    expect(submission.state).toBe("complete");
    expect(getPreservationState({ preservation: submission })).toBe("complete");
  });

  it("marks the submission failed when nothing succeeded or a run error occurred", () => {
    const submission = buildPreservationSubmission({
      id: "run-3",
      startedAt: "s",
      finishedAt: "f",
      outcomes: { image: failed("page.goto failed") },
      runError: new Error("Browser has been open for more than 5 minutes."),
    });
    expect(submission.state).toBe("failed");
    expect(submission.error).toContain("more than 5 minutes");
    expect(getFailedFormatKeys({ preservation: submission })).toEqual([
      "image",
    ]);
    expect(getFormatFailureReason({ preservation: submission }, "image")).toBe(
      "page.goto failed"
    );
  });

  it("ignores malformed or legacy preservation values", () => {
    expect(readPreservationSubmission(null)).toBeNull();
    expect(readPreservationSubmission({})).toBeNull();
    expect(readPreservationSubmission({ version: 2, id: "x" })).toBeNull();
    expect(getPreservationState({})).toBeNull();
    expect(getFormatFailureReason(null, "image")).toBeNull();
  });

  it("builds an incremental retry reset that keeps successful columns", () => {
    const link = {
      preview: "archives/preview/7/1.jpeg",
      image: "unavailable",
      pdf: null,
      readable: "archives/7/1_readability.json",
      monolith: "archives/7/1.html",
    };

    expect(getIncrementalRetryReset(link)).toEqual({
      image: null,
      pdf: null,
    });
  });

  it("maps reader ArchivedFormat values to column keys", () => {
    expect(formatKeyFromArchivedFormat(0)).toBe("image"); // png
    expect(formatKeyFromArchivedFormat(1)).toBe("image"); // jpeg
    expect(formatKeyFromArchivedFormat(2)).toBe("pdf");
    expect(formatKeyFromArchivedFormat(3)).toBe("readable");
    expect(formatKeyFromArchivedFormat(4)).toBe("monolith");
    expect(formatKeyFromArchivedFormat(99)).toBeNull();
  });

  it("humanizes known infrastructure failures while keeping unknown messages", () => {
    expect(
      describePreservationFailure(
        new Error("page.screenshot: Timeout 30000ms exceeded.")
      )
    ).toContain("timed out");
    expect(
      describePreservationFailure(
        new Error("page.goto: net::ERR_CONNECTION_REFUSED at https://x")
      )
    ).toContain("could not be reached");
    expect(describePreservationFailure(new Error("screenshot boom"))).toBe(
      "screenshot boom"
    );
    expect(
      describePreservationFailure(
        new Error("Screenshot is larger than the 100 MB buffer limit.")
      )
    ).toContain("buffer limit");
  });

  it("resolves archival settings from tags when archival tags exist", () => {
    const settings = getArchivalFormatSettings({
      tags: [
        {
          archiveAsScreenshot: false,
          archiveAsMonolith: true,
          archiveAsPDF: false,
          archiveAsReadable: true,
          archiveAsWaybackMachine: false,
        },
      ],
      collection: {
        owner: {
          archiveAsScreenshot: true,
          archiveAsMonolith: true,
          archiveAsPDF: true,
          archiveAsReadable: true,
          archiveAsWaybackMachine: true,
        },
      },
    });
    expect(settings).toEqual({
      archiveAsScreenshot: false,
      archiveAsMonolith: true,
      archiveAsPDF: false,
      archiveAsReadable: true,
      archiveAsWaybackMachine: false,
    });
  });

  it("falls back to the owner defaults without archival tags", () => {
    const settings = getArchivalFormatSettings({
      tags: [{ name: "reading" } as any],
      collection: {
        owner: {
          archiveAsScreenshot: true,
          archiveAsMonolith: false,
          archiveAsPDF: false,
          archiveAsReadable: true,
          archiveAsWaybackMachine: false,
        },
      },
    });
    expect(settings.archiveAsScreenshot).toBe(true);
    expect(settings.archiveAsReadable).toBe(true);
    expect(settings.archiveAsMonolith).toBe(false);
  });
});
