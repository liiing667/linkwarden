import { Page } from "playwright";
import { createFile } from "@linkwarden/filesystem";
import { prisma } from "@linkwarden/prisma";
import { Link } from "@linkwarden/prisma/client";
import { ArchivalSettings } from "@linkwarden/types/global";

export const SCREENSHOT_PATH = (collectionId: number, linkId: number) =>
  `archives/${collectionId}/${linkId}.jpeg`;

export const PDF_PATH = (collectionId: number, linkId: number) =>
  `archives/${collectionId}/${linkId}.pdf`;

const bufferLimitMB = (envName: string, fallback: number) =>
  Number(process.env[envName]) || fallback;

/**
 * Scroll the page to the bottom so full-page captures include lazily loaded
 * content. The scroll loop is raced against a timeout so a page that keeps
 * reporting a growing height cannot stall the whole submission.
 */
export const autoScrollPage = async (page: Page): Promise<void> => {
  await page.evaluate(autoScroll, Number(process.env.AUTOSCROLL_TIMEOUT) || 30);
};

const autoScroll = async (AUTOSCROLL_TIMEOUT: number) => {
  const timeoutPromise = new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, AUTOSCROLL_TIMEOUT * 1000);
  });

  const scrollingPromise = new Promise<void>((resolve) => {
    let totalHeight = 0;
    let distance = 100;
    let scrollDown = setInterval(() => {
      let scrollHeight = document.body.scrollHeight;
      window.scrollBy(0, distance);
      totalHeight += distance;
      if (totalHeight >= scrollHeight) {
        clearInterval(scrollDown);
        window.scroll(0, 0);
        resolve();
      }
    }, 100);
  });

  await Promise.race([scrollingPromise, timeoutPromise]);
};

/**
 * Capture a full-page JPEG screenshot, store it and persist the path. Throws
 * with an understandable message when capture/storage/persistence fails so
 * the caller can record a per-format failure without aborting other formats.
 */
export const handleScreenshot = async (
  link: Pick<Link, "id" | "collectionId">,
  page: Page
): Promise<string> => {
  const maxMB = bufferLimitMB("SCREENSHOT_MAX_BUFFER", 100);
  const screenshot = await page.screenshot({ fullPage: true, type: "jpeg" });

  if (Buffer.byteLength(screenshot) > 1024 * 1024 * maxMB) {
    throw new Error(
      `Screenshot is larger than the ${maxMB} MB buffer limit (SCREENSHOT_MAX_BUFFER).`
    );
  }

  const filePath = SCREENSHOT_PATH(link.collectionId, link.id);
  await createFile({ data: screenshot, filePath });
  await prisma.link.update({
    where: { id: link.id },
    data: { image: filePath },
  });

  return filePath;
};

/**
 * Render the page to PDF, store it and persist the path. Failures throw so
 * the submission records a reason instead of silently dropping the format.
 */
export const handlePdf = async (
  link: Pick<Link, "id" | "collectionId">,
  page: Page
): Promise<string> => {
  const maxMB = bufferLimitMB("PDF_MAX_BUFFER", 100);

  const margins = {
    top: process.env.PDF_MARGIN_TOP || "15px",
    bottom: process.env.PDF_MARGIN_BOTTOM || "15px",
  };

  const pdf = await page.pdf({
    width: "1366px",
    height: "1931px",
    printBackground: true,
    margin: margins,
  });

  if (Buffer.byteLength(pdf) > 1024 * 1024 * maxMB) {
    throw new Error(
      `PDF is larger than the ${maxMB} MB buffer limit (PDF_MAX_BUFFER).`
    );
  }

  const filePath = PDF_PATH(link.collectionId, link.id);
  await createFile({ data: pdf, filePath });
  await prisma.link.update({
    where: { id: link.id },
    data: { pdf: filePath },
  });

  return filePath;
};

export interface FormatTaskOutcome {
  ok: boolean;
  path?: string;
  error?: string;
}

/**
 * Backwards-compatible orchestrator: scroll once, then run screenshot and PDF
 * independently so one format's failure never prevents the other. Unlike the
 * previous implementation it returns each format's outcome instead of
 * swallowing rejections via `Promise.allSettled`.
 */
const handleScreenshotAndPdf = async (
  link: Link,
  page: Page,
  archivalSettings: ArchivalSettings
): Promise<{ image?: FormatTaskOutcome; pdf?: FormatTaskOutcome }> => {
  await autoScrollPage(page);

  const linkExists = await prisma.link.findUnique({
    where: { id: link.id },
  });
  if (!linkExists) return {};

  const outcomes: { image?: FormatTaskOutcome; pdf?: FormatTaskOutcome } = {};

  if (
    archivalSettings.archiveAsScreenshot &&
    !link.image?.startsWith("archive")
  ) {
    try {
      outcomes.image = {
        ok: true,
        path: await handleScreenshot(linkExists, page),
      };
    } catch (error) {
      outcomes.image = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (archivalSettings.archiveAsPDF && !link.pdf?.startsWith("archive")) {
    try {
      outcomes.pdf = { ok: true, path: await handlePdf(linkExists, page) };
    } catch (error) {
      outcomes.pdf = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return outcomes;
};

export default handleScreenshotAndPdf;
