import type { NextApiRequest, NextApiResponse } from "next";
import getCollections from "@/lib/api/controllers/collections/getCollections";
import postCollection from "@/lib/api/controllers/collections/postCollection";
import moveCollections from "@/lib/api/controllers/collections/moveCollections";
import verifyUser from "@/lib/api/verifyUser";
import captureEvent from "@/lib/api/captureEvent";
import { Collection } from "@linkwarden/prisma/client";

export default async function collections(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const user = await verifyUser({ req, res });
  if (!user) return;

  if (req.method === "GET") {
    const collections = await getCollections(user.id);
    return res
      .status(collections.status)
      .json({ response: collections.response });
  } else if (req.method === "PUT" || req.method === "PATCH") {
    if (process.env.NEXT_PUBLIC_DEMO === "true")
      return res.status(400).json({
        response:
          "This action is disabled because this is a read-only demo of Linkwarden.",
      });

    // Moving several collections is one request so the whole resulting tree
    // can be validated and saved together.
    const moved = await moveCollections(user.id, req.body);
    return res.status(moved.status).json({ response: moved.response });
  } else if (req.method === "POST") {
    if (process.env.NEXT_PUBLIC_DEMO === "true")
      return res.status(400).json({
        response:
          "This action is disabled because this is a read-only demo of Linkwarden.",
      });

    // A batch of parent moves may also arrive as a POST.
    if (
      Array.isArray(req.body) ||
      (req.body &&
        typeof req.body === "object" &&
        (Array.isArray(req.body.moves) ||
          Array.isArray(req.body.ids) ||
          Array.isArray(req.body.collectionIds) ||
          Array.isArray(req.body.updates) ||
          Array.isArray(req.body.relations)))
    ) {
      const moved = await moveCollections(user.id, req.body);
      return res.status(moved.status).json({ response: moved.response });
    }

    const newCollection = await postCollection(req.body, user.id);

    if (newCollection.status === 200)
      captureEvent({
        req,
        user,
        event: "collection_created",
        properties: {
          is_subcollection: Boolean(
            (newCollection.response as Collection).parentId
          ),
        },
      });

    return res
      .status(newCollection.status)
      .json({ response: newCollection.response });
  }
}
