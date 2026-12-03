import type { NextApiRequest, NextApiResponse } from "next";
import moveCollections from "@/lib/api/controllers/collections/moveCollections";
import verifyUser from "@/lib/api/verifyUser";

export default async function collectionsBatch(
  req: NextApiRequest,
  res: NextApiResponse
) {
  const user = await verifyUser({ req, res });
  if (!user) return;

  if (req.method === "PUT" || req.method === "PATCH" || req.method === "POST") {
    if (process.env.NEXT_PUBLIC_DEMO === "true")
      return res.status(400).json({
        response:
          "This action is disabled because this is a read-only demo of Linkwarden.",
      });

    const moved = await moveCollections(user.id, req.body);
    return res.status(moved.status).json({ response: moved.response });
  }

  return res.status(405).json({ response: "Method not allowed." });
}
