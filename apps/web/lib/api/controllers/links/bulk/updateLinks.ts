import {
  BulkLinkUpdateItemResult,
  BulkUpdateLinksResponse,
  LinkIncludingShortenedCollectionAndTags,
} from "@linkwarden/types/global";
import updateLinkById from "../linkId/updateLinkById";
import {
  BulkUpdateLinksSchema,
  UpdateLinkSchemaType,
} from "@linkwarden/lib/schemaValidation";
import { prisma } from "@linkwarden/prisma";

export default async function updateLinks(
  userId: number,
  links: { id: number }[],
  removePreviousTags: boolean,
  newData: Pick<
    LinkIncludingShortenedCollectionAndTags,
    "tags" | "collectionId"
  >
): Promise<{ response: string | BulkUpdateLinksResponse; status: number }> {
  const dataValidation = BulkUpdateLinksSchema.safeParse({
    links,
    removePreviousTags,
    newData,
  });

  if (!dataValidation.success) {
    return {
      response: `Error: ${
        dataValidation.error.issues[0].message
      } [${dataValidation.error.issues[0].path.join(", ")}]`,
      status: 400,
    };
  }

  const {
    links: validLinks,
    removePreviousTags: shouldRemovePreviousTags,
    newData: validNewData,
  } = dataValidation.data;

  const ids = validLinks.map((l) => l.id);

  const dbLinks = await prisma.link.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      name: true,
      url: true,
      description: true,
      icon: true,
      iconWeight: true,
      color: true,
      collectionId: true,
      collection: { select: { id: true, ownerId: true } },
      tags: { select: { name: true } },
    },
  });

  // Map id -> link for quick lookup
  const byId = new Map(dbLinks.map((l) => [l.id, l]));

  const results: BulkLinkUpdateItemResult[] = [];

  for (const l of validLinks) {
    const link = byId.get(l.id);

    if (!link) continue;

    const updatedData: UpdateLinkSchemaType = {
      ...link,
      tags: [...(validNewData.tags ?? [])],
      collection: {
        ...link.collection,
        id: validNewData.collectionId ?? link.collection.id,
      },
    };

    try {
      const updatedLink = await updateLinkById(
        userId,
        link.id as number,
        updatedData,
        shouldRemovePreviousTags
      );

      if (updatedLink.status === 200) {
        results.push({
          id: link.id,
          name: link.name,
          url: link.url,
          success: true,
          status: 200,
        });
      } else {
        results.push({
          id: link.id,
          name: link.name,
          url: link.url,
          success: false,
          status: updatedLink.status,
          message:
            typeof updatedLink.response === "string"
              ? updatedLink.response
              : "This link could not be updated.",
        });
      }
    } catch (error) {
      // A single unexpected failure must not abort the rest of the batch.
      results.push({
        id: link.id,
        name: link.name,
        url: link.url,
        success: false,
        status: 500,
        message:
          error instanceof Error
            ? error.message
            : "This link could not be updated.",
      });
    }
  }

  // Links requested but missing from the database (or otherwise never processed).
  for (const id of ids) {
    if (!results.some((r) => r.id === id)) {
      results.push({
        id,
        name: null,
        url: null,
        success: false,
        status: 404,
        message: "Link not found.",
      });
    }
  }

  const succeeded = results.filter((r) => r.success).length;
  const failed = results.length - succeeded;
  const response: BulkUpdateLinksResponse = {
    total: results.length,
    succeeded,
    failed,
    results,
  };

  // Keep the endpoint's historical status contract: 200 only when every item
  // succeeded, otherwise 400. The granular outcome (and the original per-link
  // status, e.g. 401/404) is carried in `results` so clients can render each
  // item and retry only the failed ones.
  const status = failed === 0 ? 200 : 400;

  return { response, status };
}
