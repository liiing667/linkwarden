import { prisma } from "@linkwarden/prisma";
import { Prisma } from "@linkwarden/prisma/client";
import type {
  WorkerBatchProgress,
  WorkerRotationPosition,
} from "@linkwarden/types/global";

export type WorkerScheduleMode = "links" | "tags";

export type WorkerStateRecord = {
  id: number;
  mode: string;
  cursorUserId: number | null;
  batchId: string | null;
  batchStartedAt: Date | null;
  batchCompletedAt: Date | null;
  batchTarget: number;
  batchLinkIds: Prisma.JsonValue;
  batchUserIds: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
};

type SchedulerLink = {
  url?: string | null;
  type?: string | null;
  lastPreserved?: Date | string | null;
  aiTagged?: boolean | null;
  image?: string | null;
  pdf?: string | null;
  readable?: string | null;
  monolith?: string | null;
  collection?: {
    owner?: {
      aiTaggingMethod?: string | null;
    } | null;
  } | null;
};

/** The `from` predicate for links the worker still has to process. */
export const getWorkerLinkWhere = (
  mode: WorkerScheduleMode
): Prisma.LinkWhereInput =>
  mode === "tags"
    ? {
        url: { not: null },
        type: "url",
        lastPreserved: { not: null },
        aiTagged: false,
        collection: {
          is: {
            owner: {
              is: {
                aiTaggingMethod: { not: "DISABLED" },
              },
            },
          },
        },
      }
    : {
        url: { not: null },
        lastPreserved: null,
      };

/** Users eligible for the same filters the worker has always used. */
export const getWorkerUserWhere = (
  baseLinkWhere: Prisma.LinkWhereInput
): Prisma.UserWhereInput => {
  const trialPeriodDays = process.env.NEXT_PUBLIC_TRIAL_PERIOD_DAYS || 14;
  const requireCC = process.env.NEXT_PUBLIC_REQUIRE_CC === "true";

  return {
    createdLinks: {
      some: {
        ...baseLinkWhere,
      },
    },
    ...(process.env.STRIPE_SECRET_KEY
      ? {
          OR: [
            { subscriptions: { is: { active: true } } },
            { parentSubscription: { is: { active: true } } },
            ...(requireCC
              ? []
              : [
                  {
                    createdAt: {
                      gte: new Date(
                        new Date().getTime() -
                          Number(trialPeriodDays) * 86400000
                      ),
                    },
                  },
                ]),
          ],
        }
      : {}),
    ...(process.env.NEXT_PUBLIC_EMAIL_PROVIDER === "true"
      ? {
          emailVerified: { not: null },
        }
      : {}),
  };
};

export const parseWorkerBatchIds = (value: unknown): number[] => {
  if (!Array.isArray(value)) return [];

  return value
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && Number.isInteger(id) && id > 0);
};

export const isWorkerLinkDone = (
  link: SchedulerLink,
  mode: WorkerScheduleMode
) => (mode === "tags" ? Boolean(link.aiTagged) : Boolean(link.lastPreserved));

export const isWorkerLinkPending = (
  link: SchedulerLink,
  mode: WorkerScheduleMode
) => {
  if (mode === "tags") {
    return Boolean(
      link.url &&
      link.type === "url" &&
      link.lastPreserved &&
      !link.aiTagged &&
      link.collection?.owner?.aiTaggingMethod !== "DISABLED"
    );
  }

  return Boolean(link.url && !link.lastPreserved);
};

export const isWorkerLinkFailed = (
  link: SchedulerLink,
  mode: WorkerScheduleMode
) => {
  if (mode === "tags") return false;

  return Boolean(
    link.lastPreserved &&
    link.image === "unavailable" &&
    link.pdf === "unavailable" &&
    link.readable === "unavailable" &&
    link.monolith === "unavailable"
  );
};

const workerStateClient = () => (prisma as any).workerState;

export const readWorkerState = async (
  mode: WorkerScheduleMode
): Promise<WorkerStateRecord | null> => {
  const client = workerStateClient();
  if (!client?.findUnique) return null;

  try {
    return (await client.findUnique({
      where: { mode },
    })) as WorkerStateRecord | null;
  } catch {
    return null;
  }
};

export const ensureWorkerState = async (
  mode: WorkerScheduleMode
): Promise<WorkerStateRecord | null> => {
  const client = workerStateClient();
  if (!client?.findUnique || !client?.create) return null;

  try {
    const existing = (await client.findUnique({
      where: { mode },
    })) as WorkerStateRecord | null;
    if (existing) return existing;

    return (await client.create({
      data: { mode },
    })) as WorkerStateRecord;
  } catch (error) {
    // The scheduler state table is new. Do not take the whole worker down if the
    // application was upgraded before `prisma migrate deploy` ran.
    try {
      return (await client.findUnique({
        where: { mode },
      })) as WorkerStateRecord | null;
    } catch {
      console.error("Could not read worker scheduler state:", error);
      return null;
    }
  }
};

export const getWorkerBatchProgress = async (
  mode: WorkerScheduleMode
): Promise<WorkerBatchProgress> => {
  const state = await readWorkerState(mode);
  const ids = parseWorkerBatchIds(state?.batchLinkIds);

  let pending = 0;
  let failed = 0;

  if (ids.length > 0) {
    const links = await prisma.link.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        url: true,
        type: true,
        lastPreserved: true,
        aiTagged: true,
        image: true,
        pdf: true,
        readable: true,
        monolith: true,
      },
    });

    pending = links.filter((link) => isWorkerLinkPending(link, mode)).length;
    failed = links.filter(
      (link) =>
        !isWorkerLinkPending(link, mode) && isWorkerLinkFailed(link, mode)
    ).length;
  }

  const total = ids.length;
  const processed = Math.max(0, total - pending);
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;

  const startedAt = state?.batchStartedAt
    ? new Date(state.batchStartedAt).toISOString()
    : null;
  const completedAt = state?.batchCompletedAt
    ? new Date(state.batchCompletedAt).toISOString()
    : null;

  const stateName: WorkerBatchProgress["state"] = !state?.batchId
    ? "idle"
    : completedAt || pending === 0
      ? "complete"
      : "active";

  return {
    id: state?.batchId ?? null,
    batchId: state?.batchId ?? null,
    total,
    size: total,
    processed,
    completed: processed,
    done: processed,
    pending,
    remaining: pending,
    failed,
    percent,
    progress: percent,
    state: stateName,
    status: stateName,
    startedAt,
    completedAt,
  };
};

export const getWorkerRotationPosition = async (
  mode: WorkerScheduleMode
): Promise<WorkerRotationPosition> => {
  const state = await readWorkerState(mode);
  const userWhere = getWorkerUserWhere(getWorkerLinkWhere(mode));
  const findFirstUser = (args: any) => {
    const findFirst = (prisma as any).user?.findFirst;
    return findFirst ? findFirst(args) : null;
  };
  const fallbackCursor = state
    ? null
    : ((
        await findFirstUser({
          where: { AND: [userWhere, { lastPickedAt: { not: null } }] },
          orderBy: [{ lastPickedAt: "desc" }, { id: "desc" }],
          select: { id: true },
        })
      )?.id ?? null);
  const cursor = state?.cursorUserId ?? fallbackCursor;

  const nextAfterCursor =
    cursor && state
      ? await findFirstUser({
          where: { AND: [userWhere, { id: { gt: cursor } }] },
          orderBy: { id: "asc" },
          select: { id: true },
        })
      : null;

  // Start over at the first eligible user once we reach the end. This is the
  // rotation wrapping around, not a reset of the persisted position.
  const nextUser =
    nextAfterCursor ??
    (await findFirstUser({
      where: userWhere,
      orderBy: state
        ? { id: "asc" }
        : [{ lastPickedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      select: { id: true },
    }));

  return {
    lastUserId: cursor,
    nextUserId: nextUser?.id ?? null,
    lastUser: cursor,
    nextUser: nextUser?.id ?? null,
    position: cursor,
    cursor,
    updatedAt: state?.updatedAt
      ? new Date(state.updatedAt).toISOString()
      : null,
  };
};

export const getWorkerScheduleStats = async (mode: WorkerScheduleMode) => ({
  rotation: await getWorkerRotationPosition(mode),
  batch: await getWorkerBatchProgress(mode),
});
