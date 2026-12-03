import type { NextApiRequest, NextApiResponse } from "next";
import { prisma } from "@linkwarden/prisma";
import verifyUser from "@/lib/api/verifyUser";
import isValidUrl from "@/lib/shared/isValidUrl";
import { Prisma, UsersAndCollections } from "@linkwarden/prisma/client";
import getPermission from "@/lib/api/getPermission";
import { getIncrementalRetryReset } from "@linkwarden/lib/preservationSubmission";

export default async function links(req: NextApiRequest, res: NextApiResponse) {
  const user = await verifyUser({ req, res });
  if (!user) return;

  const link = await prisma.link.findUnique({
    where: {
      id: Number(req.query.id),
    },
    include: { collection: { include: { owner: true } } },
  });

  if (!link)
    return res.status(404).json({
      response: "Link not found.",
    });

  const collectionIsAccessible = await getPermission({
    userId: user.id,
    collectionId: link.collectionId,
  });

  const memberHasAccess = collectionIsAccessible?.members.some(
    (e: UsersAndCollections) => e.userId === user.id && e.canUpdate
  );

  if (!(collectionIsAccessible?.ownerId === user.id || memberHasAccess))
    return res.status(401).json({
      response: "Permission denied.",
    });

  if (req.method === "PUT") {
    if (process.env.NEXT_PUBLIC_DEMO === "true")
      return res.status(400).json({
        response:
          "This action is disabled because this is a read-only demo of Linkwarden.",
      });

    if (!link.url || !isValidUrl(link.url))
      return res.status(200).json({
        response: "Invalid URL.",
      });

    // Incremental, retryable submission: only format columns that do not
    // already point at a stored artifact are queued again. Columns holding
    // successful paths (and their files) are left untouched, so retrying
    // after e.g. a screenshot failure can no longer wipe the webpage or
    // readable archives that already succeeded. The worker runs a fresh
    // submission and records per-format outcomes with reasons.
    const retryReset = getIncrementalRetryReset(link);
    const retriedFormats = Object.keys(retryReset);

    await prisma.link.update({
      where: {
        id: link.id,
      },
      data: {
        ...retryReset,
        lastPreserved: null,
        indexVersion: null,
        preservation: Prisma.DbNull,
        clientSide: false,
      },
    });

    return res.status(200).json({
      response: "Link is being archived.",
      retriedFormats,
    });
  }
}
