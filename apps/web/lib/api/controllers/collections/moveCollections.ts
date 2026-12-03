import { prisma } from "@linkwarden/prisma";
import {
  applyCollectionParentMoves,
  CollectionTreeError,
  lockCollectionTree,
  normalizeCollectionMoves,
} from "@/lib/api/collectionTreeMoves";

/**
 * Moves every collection in `input` in one transaction. The whole resulting
 * tree is validated before the first parent changes, so a cycle or a parent
 * belonging to another member rejects the batch without leaving a partial tree.
 *
 * The first argument may be the user id or the moves themselves, so callers can
 * use either `moveCollections(userId, moves)` or `moveCollections(moves, userId)`.
 */
export default async function moveCollections(
  userIdOrMoves: number | unknown,
  movesOrUserId?: unknown,
  commonParentId?: unknown
) {
  const userId =
    typeof userIdOrMoves === "number" ? userIdOrMoves : movesOrUserId;
  let input = typeof userIdOrMoves === "number" ? movesOrUserId : userIdOrMoves;

  if (typeof userId !== "number" || !Number.isInteger(userId)) {
    return { response: "Please choose a valid user.", status: 401 };
  }

  // Also accept a list of collection ids plus one shared destination, which is
  // the shape a bulk move from a selection naturally takes.
  if (commonParentId !== undefined) {
    if (Array.isArray(input)) {
      input = input.map((item) =>
        typeof item === "number"
          ? { id: item, parentId: commonParentId }
          : { ...(item as object), parentId: commonParentId }
      );
    } else if (
      input &&
      typeof input === "object" &&
      (Array.isArray((input as any).ids) ||
        Array.isArray((input as any).collectionIds))
    ) {
      input = { ...(input as object), parentId: commonParentId };
    }
  }

  const normalized = normalizeCollectionMoves(input);

  if ("error" in normalized) {
    return {
      response: normalized.error.message,
      status: normalized.error.status,
    };
  }

  const { moves } = normalized;
  const collectionIds = moves.map((move) => move.id);

  try {
    // Validation and every write run under the same tree lock and transaction.
    // If any part fails, the transaction rolls back and the original tree stays.
    const collections = await prisma.$transaction(
      async (tx) => {
        await lockCollectionTree(tx, userId);
        const changedMoves = await applyCollectionParentMoves(
          tx,
          userId,
          moves
        );

        for (const move of changedMoves) {
          await tx.collection.update({
            where: { id: move.id },
            data: { parentId: move.parentId },
          });
        }

        return await tx.collection.findMany({
          where: { id: { in: collectionIds } },
          include: {
            _count: {
              select: { links: true },
            },
            parent: {
              select: { id: true, name: true },
            },
            members: {
              include: {
                user: {
                  select: {
                    image: true,
                    username: true,
                    name: true,
                    id: true,
                  },
                },
              },
            },
          },
        });
      },
      { maxWait: 10000, timeout: 15000 }
    );

    return { response: collections, status: 200 };
  } catch (error) {
    if (error instanceof CollectionTreeError) {
      return { response: error.message, status: error.status };
    }

    throw error;
  }
}

export type { CollectionParentMove } from "@/lib/api/collectionTreeMoves";
export { moveCollections };
