import { randomUUID } from "crypto";
import { prisma } from "@linkwarden/prisma";
import { Prisma } from "@linkwarden/prisma/client";
import {
  ensureWorkerState,
  getWorkerLinkWhere,
  getWorkerUserWhere,
  isWorkerLinkPending,
  parseWorkerBatchIds,
} from "@linkwarden/lib/workerSchedule";
import type { WorkerScheduleMode } from "@linkwarden/lib/workerSchedule";
import { LinkWithCollectionOwnerAndTags } from "@linkwarden/types/global";

type PickLinksOptions = {
  maxBatchLinks: number;
  mode?: WorkerScheduleMode;
};

const linkInclude = {
  collection: { include: { owner: true } },
  tags: true,
} as const;

// A batch abandoned by a crashed worker should eventually be released so the
// users it was stuck on get another turn in the rotation. The default is far
// longer than a normal batch, so an ordinary restart resumes it immediately.
const batchTimeoutMs = () => {
  const minutes = Number(process.env.WORKER_BATCH_TIMEOUT_MINUTES ?? 60);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60000;
};

const userLinksOrderBy = (
  mode: WorkerScheduleMode
): Prisma.LinkOrderByWithRelationInput[] =>
  mode === "tags"
    ? [{ lastPreserved: "desc" }, { id: "desc" }]
    : [{ createdAt: "desc" }, { id: "desc" }];

// Start at the user after the persisted cursor, then wrap around to the users
// with lower ids. Fetching the wrap-around half in the same step keeps a batch
// full when the rotation reaches the end of the user list.
async function findEligibleUsers(
  userWhere: Prisma.UserWhereInput,
  cursorUserId: number | null,
  limit: number,
  persistedCursor: boolean
) {
  const fetchLimit = Math.max(limit * 2, limit + 1);

  const afterCursor = await prisma.user.findMany({
    where:
      cursorUserId === null
        ? userWhere
        : { AND: [userWhere, { id: { gt: cursorUserId } }] },
    orderBy:
      cursorUserId === null && !persistedCursor
        ? [{ lastPickedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }]
        : { id: "asc" },
    select: { id: true },
    take: fetchLimit,
  });

  if (cursorUserId === null || afterCursor.length >= fetchLimit) {
    return afterCursor;
  }

  const wrapped = await prisma.user.findMany({
    where: { AND: [userWhere, { id: { lte: cursorUserId } }] },
    orderBy: { id: "asc" },
    select: { id: true },
    take: fetchLimit - afterCursor.length,
  });

  return [...afterCursor, ...wrapped];
}

export default async function getLinkBatchFairly({
  maxBatchLinks,
  mode = "links",
}: PickLinksOptions): Promise<LinkWithCollectionOwnerAndTags[]> {
  if (maxBatchLinks <= 0) return [];

  const baseLinkWhere = getWorkerLinkWhere(mode);
  const state = await ensureWorkerState(mode);

  // Resume the batch that was in flight before a restart. The claimed link ids
  // are durable, so the next worker finishes the interrupted slots rather than
  // starting over with the same users.
  if (state?.batchId) {
    const claimedIds = parseWorkerBatchIds(state.batchLinkIds);

    if (claimedIds.length > 0) {
      const claimedLinks = await prisma.link.findMany({
        where: { id: { in: claimedIds } },
        include: linkInclude,
      });

      const order = new Map<number, number>();
      claimedIds.forEach((id, index) => order.set(id, index));
      claimedLinks.sort(
        (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
      );

      const remaining = claimedLinks.filter((link) =>
        isWorkerLinkPending(link, mode)
      );
      const startedAt = state.batchStartedAt
        ? new Date(state.batchStartedAt).getTime()
        : 0;
      const expired =
        startedAt > 0 && Date.now() - startedAt > batchTimeoutMs();

      if (!expired && remaining.length > 0) {
        console.log(
          "\x1b[34m%s\x1b[0m",
          `Resuming batch ${state.batchId}: ${remaining.length} ${
            remaining.length === 1 ? "link" : "links"
          } left`
        );
        return remaining;
      }

      if (!expired && !state.batchCompletedAt) {
        const stateClient = (prisma as any).workerState;
        if (stateClient?.update) {
          await stateClient
            .update({
              where: { mode },
              data: { batchCompletedAt: new Date() },
            })
            .catch(() => {});
        }
      }
    }
  }

  const users = await findEligibleUsers(
    getWorkerUserWhere(baseLinkWhere),
    state?.cursorUserId ?? null,
    maxBatchLinks,
    state !== null
  );

  if (users.length === 0) return [];

  const userLinkLists = new Map<number, number[]>();
  for (const user of users) {
    const userLinks = await prisma.link.findMany({
      where: { ...baseLinkWhere, createdBy: { id: user.id } },
      orderBy: userLinksOrderBy(mode),
      take: maxBatchLinks,
      select: { id: true },
    });

    userLinkLists.set(
      user.id,
      userLinks.map((link) => link.id)
    );
  }

  // One link per user per pass. A user with a huge backlog therefore cannot
  // take every slot: the other eligible users are visited before the rotation
  // comes back for that user's next link.
  const pickedIds: number[] = [];
  const picked = new Set<number>();
  const offsets = new Map<number, number>();
  const servedUserIds = new Set<number>();
  let lastServedUserId: number | null = null;

  while (pickedIds.length < maxBatchLinks) {
    let addedThisRound = 0;

    for (const user of users) {
      if (pickedIds.length >= maxBatchLinks) break;

      const links = userLinkLists.get(user.id) ?? [];
      let offset = offsets.get(user.id) ?? 0;

      while (offset < links.length && picked.has(links[offset])) {
        offset++;
      }

      if (offset >= links.length) {
        offsets.set(user.id, offset);
        continue;
      }

      const linkId = links[offset];
      offsets.set(user.id, offset + 1);

      if (!picked.has(linkId)) {
        picked.add(linkId);
        pickedIds.push(linkId);
        servedUserIds.add(user.id);
        lastServedUserId = user.id;
        addedThisRound++;
      }
    }

    // Nobody contributed anything — avoid an infinite loop.
    if (addedThisRound === 0) break;
  }

  if (pickedIds.length === 0) return [];

  const now = new Date();
  const stateClient = (prisma as any).workerState;

  const writes: any[] = [
    prisma.user.updateMany({
      where: { id: { in: Array.from(servedUserIds) } },
      data: { lastPickedAt: now },
    }),
  ];

  if (stateClient?.update) {
    writes.push(
      stateClient.update({
        where: { mode },
        data: {
          cursorUserId: lastServedUserId,
          batchId: randomUUID(),
          batchStartedAt: now,
          batchCompletedAt: null,
          batchTarget: maxBatchLinks,
          batchLinkIds: pickedIds,
          batchUserIds: Array.from(servedUserIds),
        },
      })
    );
  }

  try {
    if (typeof prisma.$transaction === "function") {
      await prisma.$transaction(writes);
    } else {
      await Promise.all(writes);
    }
  } catch (error) {
    // The batch is still usable even if scheduler bookkeeping failed. Keep the
    // old rotation marker up to date so another worker can make progress.
    console.error("Could not persist worker scheduler state:", error);
    await prisma.user
      .updateMany({
        where: { id: { in: Array.from(servedUserIds) } },
        data: { lastPickedAt: now },
      })
      .catch(() => {});
  }

  const batch = await prisma.link.findMany({
    where: { id: { in: pickedIds } },
    include: linkInclude,
  });

  const order = new Map<number, number>();
  pickedIds.forEach((id, index) => order.set(id, index));
  batch.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const servedUserList = Array.from(servedUserIds);
  console.log(
    "\x1b[34m%s\x1b[0m",
    `${mode === "tags" ? "Auto-tagging" : "Processing"} ${batch.length} ${
      batch.length > 1 ? "links" : "link"
    } for the following ${
      servedUserList.length > 1 ? "userIds" : "userId"
    }: ${servedUserList.join(", ")}`
  );

  return batch;
}

export { getLinkBatchFairly };
