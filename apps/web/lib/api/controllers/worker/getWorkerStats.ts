import { MEILI_INDEX_VERSION } from "@linkwarden/lib/constants";
import { prisma } from "@linkwarden/prisma";
import { getWorkerScheduleStats } from "@linkwarden/lib/workerSchedule";
import { WorkerStats } from "@linkwarden/types/global";

export default async function getWorkerStats(userId: number) {
  const linkPending = await prisma.link.count({
    where: {
      url: { not: null },
      lastPreserved: null,
    },
  });

  const linkDone = await prisma.link.count({
    where: {
      lastPreserved: { not: null },
      OR: [
        { image: { not: "unavailable" } },
        { pdf: { not: "unavailable" } },
        { readable: { not: "unavailable" } },
        { monolith: { not: "unavailable" } },
      ],
    },
  });

  const linkFailed = await prisma.link.count({
    where: {
      url: { not: null },
      lastPreserved: { not: null },
      image: "unavailable",
      pdf: "unavailable",
      readable: "unavailable",
      monolith: "unavailable",
    },
  });

  const searchPending = await prisma.link.count({
    where: {
      OR: [
        { indexVersion: { not: MEILI_INDEX_VERSION } },
        { indexVersion: null },
      ],
    },
  });

  const searchDone = await prisma.link.count({
    where: {
      indexVersion: MEILI_INDEX_VERSION,
    },
  });

  // The admin page reads the persisted cursor and the links claimed for the
  // current batch, so the numbers are the same before and after a worker
  // restart. They describe real progress rather than a fresh zeroed batch.
  const schedule = await getWorkerScheduleStats("links");

  const data: WorkerStats = {
    link: {
      pending: linkPending,
      done: linkDone,
      failed: linkFailed,
      rotation: schedule.rotation,
      batch: schedule.batch,
      rotationUserId: schedule.rotation.lastUserId,
      rotationNextUserId: schedule.rotation.nextUserId,
      batchTotal: schedule.batch.total,
      batchProcessed: schedule.batch.processed,
      batchPending: schedule.batch.pending,
      batchFailed: schedule.batch.failed,
      batchPercent: schedule.batch.percent,
    },
    search: {
      pending: searchPending,
      done: searchDone,
    },
  };

  return {
    data,
    success: true,
    message: "Worker stats fetched successfully.",
    status: 200,
  };
}
