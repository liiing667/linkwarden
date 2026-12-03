import { Browser } from "playwright";
import { prisma } from "@linkwarden/prisma";
import { Prisma } from "@linkwarden/prisma/client";
import sendToWayback from "./preservationScheme/sendToWayback";
import fetchHeaders from "./fetchHeaders";
import { createFolder, readFile, removeFiles } from "@linkwarden/filesystem";
import handleMonolith from "./preservationScheme/handleMonolith";
import handleReadability from "./preservationScheme/handleReadability";
import handleArchivePreview from "./preservationScheme/handleArchivePreview";
import {
  autoScrollPage,
  handlePdf,
  handleScreenshot,
} from "./preservationScheme/handleScreenshotAndPdf";
import imageHandler from "./preservationScheme/imageHandler";
import pdfHandler from "./preservationScheme/pdfHandler";
import { LinkWithCollectionOwnerAndTags } from "@linkwarden/types/global";
import { shortenText } from "@linkwarden/lib/shortenText";
import { getDefaultContextOptions } from "./browser";
import {
  assertUrlIsSafeForServerSideFetch,
  UnsafeUrlError,
} from "@linkwarden/lib/ssrf";
import protectPageRequests from "./protectPageRequests";
import { getArchivalFormatSettings } from "@linkwarden/lib/archivalSettings";
import {
  buildPreservationSubmission,
  describePreservationFailure,
  formatPreservationError,
  isArchivePath,
  newPreservationSubmissionId,
  nowIso,
  PRESERVATION_FORMAT_KEYS,
  type PreservationFormatKey,
  type PreservationFormatResult,
  type PreservationSubmission,
} from "@linkwarden/lib/preservationSubmission";

const BROWSER_TIMEOUT = Number(process.env.BROWSER_TIMEOUT) || 5;

export default async function archiveHandler(
  link: LinkWithCollectionOwnerAndTags,
  browser: Browser
) {
  let skipPreservation =
    (process.env.DISABLE_BROWSER || process.env.DISABLE_PRESERVATION) ===
    "true";

  let skipReason: string | null = skipPreservation
    ? "Preservation is disabled on this server."
    : null;

  if (!skipPreservation && link.url) {
    try {
      await assertUrlIsSafeForServerSideFetch(link.url);
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        skipPreservation = true;
        skipReason = formatPreservationError(
          error,
          "This URL is not allowed to be fetched by the server's security policy."
        );
      } else {
        throw error;
      }
    }
  }

  if (
    skipPreservation ||
    (!link.url?.startsWith("http://") && !link.url?.startsWith("https://"))
  ) {
    const reason = skipReason ?? "Only http(s) links can be preserved.";

    const submission = buildPreservationSubmission({
      id: newPreservationSubmissionId(),
      startedAt: nowIso(),
      finishedAt: nowIso(),
      outcomes: {},
      runError: new Error(reason),
    });

    await prisma.link.update({
      where: { id: link.id },
      data: {
        lastPreserved: new Date().toISOString(),
        readable: "unavailable",
        image: "unavailable",
        monolith: "unavailable",
        pdf: "unavailable",
        preview: "unavailable",
        indexVersion: null,
        preservation: submission as unknown as Prisma.InputJsonValue,
      },
    });
    return;
  }

  const abortController = new AbortController();
  let timeoutId: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      abortController.abort();
      reject(
        new Error(
          `Browser has been open for more than ${BROWSER_TIMEOUT} minutes.`
        )
      );
    }, BROWSER_TIMEOUT * 60000);
  });

  const contextOptions = getDefaultContextOptions();
  const context = await browser.newContext(contextOptions);
  await protectPageRequests(context);
  const page = await context.newPage();

  createFolder({ filePath: `archives/preview/${link.collectionId}` });
  createFolder({ filePath: `archives/${link.collectionId}` });

  // Resolve the requested formats from archival tags or the owner's defaults,
  // using the same helper as the web retry endpoint.
  const settings = getArchivalFormatSettings(link);

  // One submission record for this run; every format reports its own outcome
  // and the link-level state is derived from these outcomes in `finally`.
  const startedAt = nowIso();
  const submissionId = newPreservationSubmissionId();
  const outcomes: Partial<
    Record<PreservationFormatKey, PreservationFormatResult>
  > = {};

  const recordOutcome = (
    key: PreservationFormatKey,
    result: Omit<PreservationFormatResult, "at">
  ) => {
    outcomes[key] = { ...result, at: nowIso() };
  };

  // Run a single format in isolation: a failure is recorded with a reason and
  // never prevents the other formats of the same submission from succeeding.
  const runFormat = async (
    key: PreservationFormatKey,
    task: () => Promise<string | null | void>
  ): Promise<void> => {
    try {
      const producedPath = await task();
      recordOutcome(key, {
        state: "success",
        ...(typeof producedPath === "string" && producedPath
          ? { path: producedPath }
          : {}),
      });
    } catch (error) {
      console.error(
        `Preservation format "${key}" failed for link ${link.url ?? link.id}:`,
        error
      );
      recordOutcome(key, {
        state: "failed",
        error: describePreservationFailure(
          error,
          `Could not preserve the ${key} format.`
        ),
      });
    }
  };

  const markAlreadyPreserved = (
    key: PreservationFormatKey,
    path: string | null | undefined
  ) => {
    if (isArchivePath(path)) {
      recordOutcome(key, { state: "success", path });
    } else {
      recordOutcome(key, { state: "skipped" });
    }
  };

  let runError: unknown = null;

  try {
    await Promise.race([
      (async () => {
        const { linkType, imageExtension } = await determineLinkType(
          link.id,
          link.url
        );

        // send to archive.org (fire-and-forget; the helper swallows errors)
        if (settings.archiveAsWaybackMachine && link.url) {
          sendToWayback(link.url);
        }

        if (linkType === "image" && !isArchivePath(link.image)) {
          await runFormat("image", () => imageHandler(link, imageExtension));
          return;
        } else if (linkType === "pdf" && !isArchivePath(link.pdf)) {
          await runFormat("pdf", () => pdfHandler(link));
          return;
        } else if (link.url) {
          await page.goto(link.url, { waitUntil: "domcontentloaded" });

          // Handle Monolith content being sent in beforehand while making sure
          // other values line up (e.g. retrying a screenshot after the
          // single-file HTML was already preserved).
          if (link.monolith?.endsWith(".html")) {
            const file = await readFile(link.monolith);

            if (file.contentType == "text/html") {
              const fileContent = file.file;

              if (typeof fileContent === "string") {
                await page.setContent(fileContent, {
                  waitUntil: "domcontentloaded",
                });
              } else {
                await page.setContent(fileContent.toString("utf-8"), {
                  waitUntil: "domcontentloaded",
                });
              }
            }
          }

          const metaDescription = await page.evaluate(() => {
            const description = document.querySelector(
              'meta[name="description"]'
            );
            return description?.getAttribute("content") ?? undefined;
          });

          await prisma.link.update({
            where: { id: link.id },
            data: {
              metaDescription: shortenText(metaDescription?.trim(), 500),
            },
          });

          const content = await page.content();

          // Preview is always produced for web pages unless one already exists.
          if (isArchivePath(link.preview)) {
            markAlreadyPreserved("preview", link.preview);
          } else {
            await runFormat("preview", () => handleArchivePreview(link, page));
          }

          // Readability
          if (!settings.archiveAsReadable) {
            recordOutcome("readable", { state: "skipped" });
          } else if (isArchivePath(link.readable)) {
            markAlreadyPreserved("readable", link.readable);
          } else {
            await runFormat("readable", async () => {
              const path = await handleReadability(content, link);
              if (!path) {
                throw new Error(
                  "No readable article content could be extracted from this page."
                );
              }
              return path;
            });
          }

          // Screenshot / PDF share one scroll pass and run independently.
          const wantsScreenshot =
            settings.archiveAsScreenshot && !isArchivePath(link.image);
          const wantsPdf = settings.archiveAsPDF && !isArchivePath(link.pdf);

          if (wantsScreenshot || wantsPdf) {
            await autoScrollPage(page).catch((error) => {
              // A failed scroll does not invalidate the captures; the
              // screenshot/PDF calls themselves will report real failures.
              console.error("Auto-scroll failed:", error);
            });

            const linkExists = await prisma.link.findUnique({
              where: { id: link.id },
            });

            if (!linkExists) {
              for (const key of ["image", "pdf"] as const) {
                if (!outcomes[key]) recordOutcome(key, { state: "skipped" });
              }
            } else {
              if (settings.archiveAsScreenshot) {
                if (wantsScreenshot) {
                  await runFormat("image", () =>
                    handleScreenshot(linkExists, page)
                  );
                } else {
                  markAlreadyPreserved("image", linkExists.image);
                }
              } else {
                recordOutcome("image", { state: "skipped" });
              }

              if (settings.archiveAsPDF) {
                if (wantsPdf) {
                  await runFormat("pdf", () => handlePdf(linkExists, page));
                } else {
                  markAlreadyPreserved("pdf", linkExists.pdf);
                }
              } else {
                recordOutcome("pdf", { state: "skipped" });
              }
            }
          } else {
            if (settings.archiveAsScreenshot) {
              markAlreadyPreserved("image", link.image);
            } else {
              recordOutcome("image", { state: "skipped" });
            }

            if (settings.archiveAsPDF) {
              markAlreadyPreserved("pdf", link.pdf);
            } else {
              recordOutcome("pdf", { state: "skipped" });
            }
          }

          // Monolith (single-file webpage)
          if (!settings.archiveAsMonolith) {
            recordOutcome("monolith", { state: "skipped" });
          } else if (isArchivePath(link.monolith)) {
            markAlreadyPreserved("monolith", link.monolith);
          } else {
            await runFormat("monolith", () =>
              handleMonolith(link, content, abortController.signal)
            );
          }
        }
      })(),
      timeoutPromise,
    ]);
  } catch (err) {
    runError = err;
    console.log("Failed Link:", link.url);
    console.log("Reason:", err);
    throw err;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }

    const finalLink = await prisma.link.findUnique({
      where: { id: link.id },
    });

    if (finalLink) {
      // Make the record complete and consistent: any format without a
      // terminal outcome (e.g. the run timed out mid-capture) is resolved
      // from the persisted column or marked failed with the run reason.
      for (const key of PRESERVATION_FORMAT_KEYS) {
        if (outcomes[key]) continue;

        const columnValue = finalLink[key];
        if (isArchivePath(columnValue)) {
          recordOutcome(key, { state: "success", path: columnValue });
        } else if (runError) {
          recordOutcome(key, {
            state: "failed",
            error: describePreservationFailure(
              runError,
              "The preservation run did not finish in time."
            ),
          });
        } else {
          recordOutcome(key, { state: "skipped" });
        }
      }

      const submission: PreservationSubmission = buildPreservationSubmission({
        id: submissionId,
        startedAt,
        finishedAt: nowIso(),
        outcomes,
        runError,
      });

      await prisma.link.update({
        where: { id: link.id },
        data: {
          lastPreserved: new Date().toISOString(),
          // Keep the historical "unavailable" marker convention for the reader
          // UI; the precise reason lives in the submission record above.
          readable: !finalLink.readable ? "unavailable" : undefined,
          image: !finalLink.image ? "unavailable" : undefined,
          monolith: !finalLink.monolith ? "unavailable" : undefined,
          pdf: !finalLink.pdf ? "unavailable" : undefined,
          preview: !finalLink.preview ? "unavailable" : undefined,
          preservation: submission as unknown as Prisma.InputJsonValue,
          indexVersion: null,
        },
      });
    } else {
      await removeFiles(link.id, link.collectionId);
    }

    await context?.close().catch(() => {});
  }
}

// Determine the type of the link based on its content-type header.
async function determineLinkType(
  linkId: number,
  url?: string | null
): Promise<{
  linkType: "url" | "pdf" | "image";
  imageExtension: "png" | "jpeg";
}> {
  let linkType: "url" | "pdf" | "image" = "url";
  let imageExtension: "png" | "jpeg" = "png";

  if (!url) return { linkType: "url", imageExtension: "png" };

  const headers = await fetchHeaders(url);
  const contentType = headers?.get("content-type");

  if (contentType?.includes("application/pdf")) {
    linkType = "pdf";
  } else if (contentType?.startsWith("image")) {
    linkType = "image";
    if (contentType.includes("image/jpeg")) imageExtension = "jpeg";
    else if (contentType.includes("image/png")) imageExtension = "png";
  }

  await prisma.link.update({
    where: { id: linkId },
    data: { type: linkType },
  });

  return { linkType, imageExtension };
}
