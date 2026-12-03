/**
 * Shared model for one preservation submission (a single `archiveHandler`
 * run for a link).
 *
 * Every format produced by a run reports its own outcome, so the link's
 * completion state and every per-format status come from the same record.
 * Successful formats keep their storage paths and are never touched by a
 * later retry; failed formats keep a short, understandable reason.
 */

export const PRESERVATION_FORMAT_KEYS = [
  "preview",
  "image",
  "pdf",
  "readable",
  "monolith",
] as const;

export type PreservationFormatKey = (typeof PRESERVATION_FORMAT_KEYS)[number];

/** The four user-configurable content formats (preview is always attempted). */
export const CONTENT_FORMAT_KEYS: PreservationFormatKey[] = [
  "image",
  "pdf",
  "readable",
  "monolith",
];

export type PreservationFormatState = "success" | "failed" | "skipped";

export interface PreservationFormatResult {
  state: PreservationFormatState;
  /** Storage path of the artifact when `state` is "success". */
  path?: string;
  /** Short, human-readable failure reason when `state` is "failed". */
  error?: string;
  /** ISO timestamp of when the outcome was recorded. */
  at: string;
}

export type PreservationSubmissionState = "complete" | "partial" | "failed";

export interface PreservationSubmission {
  version: 1;
  /** Stable id of this retryable submission/run. */
  id: string;
  startedAt: string;
  finishedAt: string;
  /** Aggregate status derived from the per-format outcomes below. */
  state: PreservationSubmissionState;
  /** Formats this submission attempted (or was asked to produce). */
  requested: PreservationFormatKey[];
  /** One outcome per format key. */
  formats: Partial<Record<PreservationFormatKey, PreservationFormatResult>>;
  /** Run-level failure (browser/timeout/abort/security block), if any. */
  error?: string;
}

/** Marker stored in a format column when the format could not be produced. */
export const UNAVAILABLE_FORMAT = "unavailable";

/** All archived artifacts live under this storage prefix. */
export const ARCHIVE_PATH_PREFIX = "archives/";

const MAX_REASON_LENGTH = 500;

/**
 * A format column holds a usable artifact exactly when it points at a file in
 * the archive storage (the `unavailable` marker and `null` both mean there is
 * nothing the reader can open).
 */
export function isArchivePath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(ARCHIVE_PATH_PREFIX);
}

/** Whether a format column currently has a successfully preserved file. */
export function isFormatPreserved(value: unknown): boolean {
  return isArchivePath(value);
}

/** Turn any thrown value into a short reason a user can understand. */
export function formatPreservationError(
  error: unknown,
  fallback = "The preservation failed for an unknown reason."
): string {
  let message: string | undefined;

  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === "string") {
    message = error;
  } else if (error && typeof error === "object") {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === "string") message = maybeMessage;
  }

  const trimmed = message?.trim();
  if (trimmed) return trimmed.slice(0, MAX_REASON_LENGTH);
  return fallback;
}

export function newPreservationSubmissionId(): string {
  return `pres_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

/**
 * Turn a low-level preservation error (Playwright/network/archiver) into a
 * short, understandable reason. Known infrastructure failures get a plain
 * explanation with the original detail appended; unknown errors are passed
 * through verbatim so no information is lost.
 */
export function describePreservationFailure(
  error: unknown,
  fallback = "This format could not be preserved."
): string {
  const raw = formatPreservationError(error, fallback);
  const lower = raw.toLowerCase();

  let friendly: string | null = null;

  if (
    /larger than the .* mb buffer|buffer size exceeded|buffer limit/i.test(raw)
  ) {
    friendly = raw; // already an actionable, explicit message
  } else if (/timeout|timed out|exceeded \d+ ?ms/i.test(lower)) {
    friendly = "Preservation timed out while producing this format.";
  } else if (
    /target page[^\n]*closed|target closed|context or browser has been closed|browser (has been|was) closed|page has been closed/i.test(
      lower
    )
  ) {
    friendly =
      "The browser page was closed before this format finished capturing.";
  } else if (
    /net::err_|enotfound|econnrefused|econnreset|etimedout|failed to fetch|could not resolve host|getaddrinfo|network error/i.test(
      lower
    )
  ) {
    friendly = "The source page could not be reached over the network.";
  } else if (/monolith exited with code/i.test(lower)) {
    friendly =
      "The single-file webpage archiver (Monolith) exited with an error.";
  } else if (/monolith produced an empty file/i.test(lower)) {
    friendly = "The single-file webpage archiver produced an empty file.";
  } else if (/monolith output exceeded buffer/i.test(lower)) {
    friendly = raw;
  }

  if (!friendly) return raw;
  return friendly === raw ? raw : `${friendly} Details: ${raw.slice(0, 200)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Narrow an untrusted Prisma JSON value into a submission record. Returns
 * `null` for anything that was not written by this code (older links, null,
 * corrupted JSON, ...).
 */
export function readPreservationSubmission(
  value: unknown
): PreservationSubmission | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (typeof record.id !== "string" || !record.id) return null;
  if (typeof record.startedAt !== "string" || !record.startedAt) return null;
  if (typeof record.finishedAt !== "string" || !record.finishedAt) return null;
  if (
    record.state !== "complete" &&
    record.state !== "partial" &&
    record.state !== "failed"
  ) {
    return null;
  }
  if (!record.formats || typeof record.formats !== "object") return null;
  if (!Array.isArray(record.requested)) return null;
  return value as PreservationSubmission;
}

export function getPreservationState(
  link: { preservation?: unknown } | null | undefined
): PreservationSubmissionState | null {
  return readPreservationSubmission(link?.preservation)?.state ?? null;
}

/** Human-readable failure reason for one format of the latest submission. */
export function getFormatFailureReason(
  link: { preservation?: unknown } | null | undefined,
  format: PreservationFormatKey
): string | null {
  const submission = readPreservationSubmission(link?.preservation);
  const result = submission?.formats?.[format];
  if (result?.state !== "failed") return null;
  return result.error?.trim() || "This format could not be preserved.";
}

/** Keys of the formats that failed in the latest submission. */
export function getFailedFormatKeys(
  link: { preservation?: unknown } | null | undefined
): PreservationFormatKey[] {
  const submission = readPreservationSubmission(link?.preservation);
  if (!submission) return [];
  return PRESERVATION_FORMAT_KEYS.filter((key) => {
    const result = submission.formats[key];
    return result?.state === "failed";
  });
}

interface BuildSubmissionParams {
  id: string;
  startedAt: string;
  finishedAt: string;
  outcomes: Partial<Record<PreservationFormatKey, PreservationFormatResult>>;
  /** Fatal/run-level error (timeout, browser crash, blocked URL, ...). */
  runError?: unknown;
  requested?: PreservationFormatKey[];
}

/**
 * Build the single submission record for a run, deriving the aggregate link
 * state from the per-format outcomes.
 */
export function buildPreservationSubmission({
  id,
  startedAt,
  finishedAt,
  outcomes,
  runError,
  requested,
}: BuildSubmissionParams): PreservationSubmission {
  const formats: PreservationSubmission["formats"] = { ...outcomes };

  const attemptedKeys = PRESERVATION_FORMAT_KEYS.filter((key) => {
    const result = formats[key];
    return Boolean(result) && result!.state !== "skipped";
  });

  const succeededKeys = attemptedKeys.filter(
    (key) => formats[key]?.state === "success"
  );
  const failedKeys = attemptedKeys.filter(
    (key) => formats[key]?.state === "failed"
  );

  let state: PreservationSubmissionState;
  if (attemptedKeys.length === 0) {
    state = runError ? "failed" : "complete";
  } else if (failedKeys.length === 0) {
    state = "complete";
  } else if (succeededKeys.length === 0) {
    state = "failed";
  } else {
    state = "partial";
  }

  const submission: PreservationSubmission = {
    version: 1,
    id,
    startedAt,
    finishedAt,
    state,
    requested: requested ?? attemptedKeys,
    formats,
  };

  if (runError) {
    submission.error = formatPreservationError(
      runError,
      "The preservation run did not finish."
    );
  }

  return submission;
}

/**
 * Column updates for an incremental retry: every format column that does not
 * already point at a stored artifact is returned to `null` so the worker runs
 * that format again. Columns holding a successful path are left untouched and
 * their files are never deleted.
 */
export function getIncrementalRetryReset<
  T extends Partial<Record<PreservationFormatKey, string | null | undefined>>,
>(link: T): Partial<Record<PreservationFormatKey, null>> {
  const reset: Partial<Record<PreservationFormatKey, null>> = {};
  for (const key of PRESERVATION_FORMAT_KEYS) {
    if (!isArchivePath(link[key])) {
      reset[key] = null;
    }
  }
  return reset;
}

/** Map the reader's `ArchivedFormat` enum value to a Link format column key. */
export function formatKeyFromArchivedFormat(
  format: number
): PreservationFormatKey | null {
  switch (format) {
    case 0: // ArchivedFormat.png
    case 1: // ArchivedFormat.jpeg
      return "image";
    case 2: // ArchivedFormat.pdf
      return "pdf";
    case 3: // ArchivedFormat.readability
      return "readable";
    case 4: // ArchivedFormat.monolith
      return "monolith";
    default:
      return null;
  }
}
