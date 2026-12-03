import { prisma } from "@linkwarden/prisma";
import getPermission from "@/lib/api/getPermission";
import {
  applyCollectionParentMoves,
  CollectionTreeError,
  lockCollectionTree,
  type CollectionParentMove,
} from "@/lib/api/collectionTreeMoves";
import {
  UpdateCollectionSchema,
  UpdateCollectionSchemaType,
} from "@linkwarden/lib/schemaValidation";
import moveCollections from "../moveCollections";

export default async function updateCollection(
  userId: number,
  collectionId: number,
  body: UpdateCollectionSchemaType
) {
  // Callers that send a batch through the per-collection route still get the
  // all-or-nothing behaviour.
  if (
    Array.isArray(body) ||
    (body && typeof body === "object" && Array.isArray((body as any).moves))
  ) {
    return await moveCollections(userId, body);
  }

  // Prisma drops the fraction from an id, so 12.5 would update collection 12
  // while the cycle check below still compares it as 12.5
  if (!collectionId || !Number.isInteger(collectionId))
    return { response: "Please choose a valid collection.", status: 401 };

  const dataValidation = UpdateCollectionSchema.safeParse(body);

  if (!dataValidation.success) {
    return {
      response: `Error: ${
        dataValidation.error.issues[0].message
      } [${dataValidation.error.issues[0].path.join(", ")}]`,
      status: 400,
    };
  }

  const data = dataValidation.data;

  const collectionIsAccessible = await getPermission({
    userId,
    collectionId,
  });

  if (!(collectionIsAccessible?.ownerId === userId))
    return { response: "Collection is not accessible.", status: 401 };

  // `null` means "leave the parent alone" for the edit modals; only `"root"` and
  // a collection id are moves. Validation happens inside the transaction below,
  // against the tree the move would produce, and under the same lock as batch
  // moves so two moves can't both pass the cycle check.
  let parentMove: CollectionParentMove | undefined;

  if (data.parentId === "root" || typeof data.parentId === "number") {
    const parentId = data.parentId === "root" ? null : data.parentId;

    // The edit modals send the collection's current parent along with every
    // change. That isn't a move, so it needs no tree validation.
    if (parentId !== collectionIsAccessible.parentId) {
      parentMove = { id: collectionId, parentId };
    }
  }

  const uniqueMembers = data.members.filter(
    (e, i, a) =>
      a.findIndex((el) => el.userId === e.userId) === i &&
      e.userId !== collectionIsAccessible.ownerId
  );

  let updatedCollection: any;

  try {
    updatedCollection = await prisma.$transaction(
      async (tx) => {
        await lockCollectionTree(tx, userId);

        if (parentMove) {
          await applyCollectionParentMoves(tx, userId, [parentMove]);
        }

        if (data.propagateToSubcollections) {
          const getAllSubCollections = async (
            parentId: number
          ): Promise<{ id: number; ownerId: number }[]> => {
            const result: { id: number; ownerId: number }[] = [];

            let frontier: number[] = [parentId];

            const seen = new Set<number>(frontier);

            while (frontier.length > 0) {
              const children = await tx.collection.findMany({
                where: { parentId: { in: frontier } },
                select: { id: true, ownerId: true },
              });

              // Only unseen children go on, or a parent cycle would loop here forever
              frontier = [];

              for (const child of children) {
                if (seen.has(child.id)) continue;
                seen.add(child.id);
                result.push(child);
                frontier.push(child.id);
              }
            }

            return result;
          };

          const subCollections = await getAllSubCollections(collectionId);

          for (const sub of subCollections) {
            await tx.usersAndCollections.deleteMany({
              where: { collectionId: sub.id },
            });

            const subMembers = uniqueMembers.filter(
              (m) => m.userId !== sub.ownerId
            );

            if (subMembers.length > 0) {
              await tx.usersAndCollections.createMany({
                data: subMembers.map((e) => ({
                  userId: e.userId,
                  collectionId: sub.id,
                  canCreate: e.canCreate,
                  canUpdate: e.canUpdate,
                  canDelete: e.canDelete,
                })),
              });
            }
          }
        }

        await tx.usersAndCollections.deleteMany({
          where: {
            collection: {
              id: collectionId,
            },
          },
        });

        return await tx.collection.update({
          where: {
            id: collectionId,
          },
          data: {
            name: data.name.trim(),
            description: data.description,
            color: data.color,
            icon: data.icon,
            iconWeight: data.iconWeight,
            isPublic: data.isPublic,
            parentId: parentMove ? parentMove.parentId : undefined,
            members: {
              create: uniqueMembers.map((e) => ({
                user: { connect: { id: e.userId } },
                canCreate: e.canCreate,
                canUpdate: e.canUpdate,
                canDelete: e.canDelete,
              })),
            },
          },
          include: {
            _count: {
              select: { links: true },
            },
            links: {
              select: {
                id: true,
              },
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
  } catch (error) {
    if (error instanceof CollectionTreeError) {
      return { response: error.message, status: error.status };
    }

    throw error;
  }

  const { links, ...dataResponse } = updatedCollection;

  const linkIds = links.map((link) => link.id);

  await prisma.link.updateMany({
    where: {
      id: {
        in: linkIds,
      },
    },
    data: {
      indexVersion: null,
    },
  });

  return { response: dataResponse, status: 200 };
}
