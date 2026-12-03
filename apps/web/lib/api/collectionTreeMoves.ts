import type { Prisma } from "@linkwarden/prisma/client";

export type CollectionParentMove = {
  id: number;
  parentId: number | null;
};

// Validation failures thrown from inside a transaction need enough information
// to answer the request the same way the single-collection update does.
export class CollectionTreeError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "CollectionTreeError";
    this.status = status;
    Object.setPrototypeOf(this, CollectionTreeError.prototype);
  }
}

const invalidCollection = () =>
  new CollectionTreeError("Please choose a valid collection.", 401);

// A parent cycle only matters when the move actually changes a parent. An edit
// that sends the parent a collection already has isn't a move, and it has to
// keep working for collections saved in a cycle before the API rejected them.
export async function applyCollectionParentMoves(
  tx: Prisma.TransactionClient,
  userId: number,
  moves: CollectionParentMove[]
) {
  const collections = await tx.collection.findMany({
    where: { ownerId: userId },
    select: { id: true, parentId: true },
  });

  const ownedIds = new Set(collections.map((collection) => collection.id));
  const finalParents = new Map<number, number | null>(
    collections.map(
      (collection) => [collection.id, collection.parentId] as const
    )
  );

  // A collection someone else owns, or one the user is only a member of, can't
  // be moved by this user. Check every one before writing any of them.
  for (const move of moves) {
    if (!ownedIds.has(move.id)) {
      throw new CollectionTreeError("Collection is not accessible.", 401);
    }
  }

  // A parent has to be owned by the user as well. Being a member of a
  // collection isn't enough to move something under it.
  for (const move of moves) {
    if (move.parentId !== null && !ownedIds.has(move.parentId)) {
      throw new CollectionTreeError(
        "You are not authorized to create a sub-collection here.",
        403
      );
    }
  }

  const changedMoves = moves.filter(
    (move) => (finalParents.get(move.id) ?? null) !== move.parentId
  );

  // Work out the tree the whole batch would produce before validating any one
  // move, so two moves in the same batch can't close a cycle between them.
  for (const move of moves) {
    finalParents.set(move.id, move.parentId);
  }

  for (const move of changedMoves) {
    // Walk up from the new parent. Reaching the moved collection means it's
    // ending up inside its own subtree. A collection seen twice means the walk
    // ran into a cycle that was already there, which isn't this move's doing.
    const visited = new Set<number>([move.id]);
    let currentId = move.parentId;

    while (currentId !== null) {
      if (currentId === move.id) {
        throw new CollectionTreeError(
          "A collection can't be moved into itself or one of its sub-collections.",
          400
        );
      }

      if (visited.has(currentId)) break;
      visited.add(currentId);

      currentId = finalParents.get(currentId) ?? null;
    }
  }

  return changedMoves;
}

// Serializes parent changes for one user's collections. Without this, two
// opposite moves can both read the old tree, pass the cycle check and commit,
// leaving a cycle behind. The lock is per transaction and released on commit or
// rollback. `pg_advisory_xact_lock` is only available on PostgreSQL, which is
// the database Linkwarden runs on.
export async function lockCollectionTree(
  tx: Prisma.TransactionClient,
  userId: number
) {
  // Some tests hand the controller a stubbed transaction client. They don't
  // need the database lock, and a stub can't provide it.
  const rawClient = tx as any;
  const sql = `SELECT pg_advisory_xact_lock(${userId}::bigint)`;

  if (typeof rawClient.$executeRawUnsafe === "function") {
    await rawClient.$executeRawUnsafe(sql);
  } else if (typeof rawClient.$queryRawUnsafe === "function") {
    await rawClient.$queryRawUnsafe(sql);
  }
}

const own = (value: unknown, key: string) =>
  typeof value === "object" &&
  value !== null &&
  Object.prototype.hasOwnProperty.call(value, key);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type MoveParseResult =
  | { ok: false; error: CollectionTreeError }
  | { ok: true; move: CollectionParentMove };

type ParentParseResult =
  | { ok: false; error: CollectionTreeError }
  | { ok: true; parentId: number | null };

function readParentId(value: unknown, key: string): ParentParseResult {
  if (value === "root" || value === null) return { ok: true, parentId: null };

  if (isObject(value) && typeof value.id === "number") {
    const parentId = value.id;
    if (Number.isInteger(parentId) && parentId > 0)
      return { ok: true, parentId };
  }

  if (typeof value === "number") {
    if (Number.isInteger(value) && value > 0)
      return { ok: true, parentId: value };
  }

  return {
    ok: false,
    error: new CollectionTreeError(
      `Error: Invalid parentId for collection ${key}. [moves]`,
      400
    ),
  };
}

function readMove(value: unknown): MoveParseResult {
  if (!isObject(value)) {
    return { ok: false, error: invalidCollection() };
  }

  const rawId = own(value, "id") ? value.id : value.collectionId;

  if (typeof rawId !== "number" || !Number.isInteger(rawId) || rawId <= 0) {
    return { ok: false, error: invalidCollection() };
  }

  if (
    !own(value, "parentId") &&
    !own(value, "parent") &&
    !own(value, "newParentId")
  ) {
    return {
      ok: false,
      error: new CollectionTreeError(
        `Error: Missing parentId for collection ${rawId}. [moves]`,
        400
      ),
    };
  }

  const rawParent = own(value, "parentId")
    ? value.parentId
    : own(value, "parent")
      ? value.parent
      : value.newParentId;
  const parent = readParentId(rawParent, String(rawId));

  if (parent.ok === false) {
    return { ok: false, error: parent.error };
  }

  return {
    ok: true,
    move: { id: rawId, parentId: parent.parentId },
  };
}

/**
 * Accepts the shapes the API has been called with: a list of
 * `{ id, parentId }` moves, a `{ moves }` / `{ updates }` / `{ relations }`
 * wrapper around one, or a bulk `{ ids, parentId }` / `{ collectionIds,
 * parentId }` request. Every entry is normalized before anything is validated
 * or written.
 */
export function normalizeCollectionMoves(input: unknown) {
  const rawMoves: unknown[] = [];
  let foundMoveContainer = false;

  if (Array.isArray(input)) {
    rawMoves.push(...input);
    foundMoveContainer = true;
  } else if (isObject(input)) {
    for (const key of ["moves", "updates", "relations"]) {
      if (Array.isArray(input[key])) {
        foundMoveContainer = true;
        rawMoves.push(...(input[key] as unknown[]));
        break;
      }

      if (isObject(input[key])) {
        foundMoveContainer = true;
        rawMoves.push(input[key]);
        break;
      }
    }

    if (rawMoves.length === 0) {
      if (Array.isArray(input.collections)) {
        foundMoveContainer = true;
        rawMoves.push(...(input.collections as unknown[]));
      } else if (isObject(input.collections)) {
        foundMoveContainer = true;
        rawMoves.push(input.collections);
      }
    }

    if (rawMoves.length === 0) {
      for (const key of ["ids", "collectionIds"]) {
        const ids = input[key];

        if (Array.isArray(ids)) {
          foundMoveContainer = true;
          const parentId = own(input, "parentId")
            ? input.parentId
            : own(input, "parent")
              ? input.parent
              : own(input, "newParentId")
                ? input.newParentId
                : input.targetParentId;

          rawMoves.push(...ids.map((id) => ({ id, parentId })));
          break;
        }
      }
    }

    if (rawMoves.length === 0 && !foundMoveContainer) rawMoves.push(input);
  } else {
    return { error: invalidCollection() };
  }

  if (rawMoves.length === 0 && foundMoveContainer) {
    return {
      error: new CollectionTreeError(
        "Error: Choose at least one collection to move. [moves]",
        400
      ),
    };
  }

  const moves = new Map<number, CollectionParentMove>();

  for (const rawMove of rawMoves) {
    const parsed = readMove(rawMove);

    if (parsed.ok === false) {
      return { error: parsed.error };
    }

    const existing = moves.get(parsed.move.id);

    // Two entries for one collection that disagree would make the batch
    // ambiguous, so neither is applied.
    if (existing && existing.parentId !== parsed.move.parentId) {
      return {
        error: new CollectionTreeError(
          `Error: Collection ${parsed.move.id} has more than one parent in this batch. [moves]`,
          400
        ),
      };
    }

    moves.set(parsed.move.id, parsed.move);
  }

  return { moves: Array.from(moves.values()) };
}
