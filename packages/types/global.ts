import {
  Collection,
  Link,
  Tag,
  User,
  DashboardSection,
  Subscription,
} from "@linkwarden/prisma/client";
import Stripe from "stripe";

type OptionalExcluding<T, TRequired extends keyof T> = Partial<T> &
  Pick<T, TRequired>;

export interface LinkIncludingShortenedCollectionAndTags
  extends Omit<
    Link,
    | "id"
    | "createdAt"
    | "collectionId"
    | "updatedAt"
    | "lastPreserved"
    | "importDate"
  > {
  id?: number;
  createdAt?: string;
  importDate?: string;
  lastPreserved?: string | Date | null;
  collectionId?: number;
  tags: Tag[];
  pinnedBy?: {
    id: number;
  }[];
  updatedAt?: string;
  collection: OptionalExcluding<Collection, "name" | "ownerId">;
}

export interface Member {
  collectionId?: number;
  userId: number;
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  user: OptionalExcluding<User, "username" | "name" | "id">;
}

export interface CollectionIncludingMembersAndLinkCount
  extends Omit<Collection, "id" | "createdAt" | "ownerId" | "updatedAt"> {
  id?: number;
  ownerId?: number;
  createdAt?: string;
  updatedAt?: string;
  _count?: { links: number };
  members: Member[];
}

export interface TagIncludingLinkCount extends Tag {
  _count?: { links: number };
}

export interface AccountSettings extends User {
  newPassword?: string;
  oldPassword?: string;
  subscription?: {
    active?: boolean;
  };
}

export interface LinksIncludingTags extends Link {
  tags: Tag[];
}

export interface PublicCollectionIncludingLinks extends Collection {
  links: LinksIncludingTags[];
}

export type LinkWithCollectionOwnerAndTags = LinksIncludingTags & {
  collection: Collection & {
    owner: User;
  };
};

export enum ViewMode {
  Card = "card",
  List = "list",
  Masonry = "masonry",
}

export enum Sort {
  DateNewestFirst = 0,
  DateOldestFirst = 1,
  NameAZ = 2,
  NameZA = 3,
  Custom = 4,
}

export enum TagSort {
  DateNewestFirst = 0,
  DateOldestFirst = 1,
  NameAZ = 2,
  NameZA = 3,
  LinkCountHighLow = 4,
  LinkCountLowHigh = 5,
}

export type Order = { [key: string]: "asc" | "desc" };

export type LinkRequestQuery = {
  sort?: Sort;
  cursor?: number;
  collectionId?: number;
  tagId?: number;
  pinnedOnly?: boolean;
  searchQueryString?: string;
};

export type TagRequestQuery = {
  sort?: TagSort;
  cursor?: number;
  search?: string;
};

export type PublicLinkRequestQuery = {
  cursor?: number;
  collectionId: number;
};

interface CollectionIncludingLinks extends Collection {
  links: LinksIncludingTags[];
}

export interface Backup extends Omit<User, "password" | "id"> {
  collections: CollectionIncludingLinks[];
  pinnedLinks: LinksIncludingTags[];
}

export type MigrationRequest = {
  format: MigrationFormat;
  data: string;
};

export enum MigrationFormat {
  linkwarden = 0,
  htmlFile = 1,
  wallabag = 2,
  omnivore = 3,
  pocket = 4,
}

export enum Plan {
  monthly = 0,
  yearly = 1,
}

export type DeleteUserBody = {
  password: string;
  cancellation_details?: {
    comment?: string;
    feedback?: Stripe.SubscriptionCancelParams.CancellationDetails.Feedback;
  };
};

export enum ArchivedFormat {
  png = 0,
  jpeg = 1,
  pdf = 2,
  readability = 3,
  monolith = 4,
}

export enum LinkType {
  url = 0,
  pdf = 1,
  image = 2,
  monolith = 3,
}

export enum TokenExpiry {
  sevenDays = 0,
  oneMonth = 1,
  twoMonths = 2,
  threeMonths = 3,
  never = 4,
}

export type ResponseObject<T = any> = {
  success: boolean;
  message: string;
  data: T;
};

export interface ArchivalSettings {
  archiveAsScreenshot: boolean;
  archiveAsMonolith: boolean;
  archiveAsPDF: boolean;
  archiveAsReadable: boolean;
  archiveAsWaybackMachine: boolean;
  aiTag: boolean;
}

export interface MobileAuth {
  status: "loading" | "authenticated" | "unauthenticated";
  session: string | null;
  instance: string | null;
}

export interface MobileData {
  shareIntent: {
    hasShareIntent: boolean;
    url: string;
  };
  theme: "light" | "dark" | "system";
  preferredBrowser: "app" | "system";
  preferredCollection: CollectionIncludingMembersAndLinkCount | null;
  offlineEnabled: boolean;
}

export interface WorkerRotationPosition {
  /** The last user the rotation served. Persisted, so it survives a restart. */
  lastUserId: number | null;
  /** The user that will be served first by the next batch. */
  nextUserId: number | null;
  /** Alias of lastUserId. */
  lastUser: number | null;
  /** Alias of nextUserId. */
  nextUser: number | null;
  /** Alias of lastUserId, for display as the rotation's resting position. */
  position: number | null;
  /** Alias of lastUserId. */
  cursor: number | null;
  updatedAt: string | null;
}

export interface WorkerBatchProgress {
  id: string | null;
  /** Alias of id. */
  batchId: string | null;
  /** Links claimed by the batch. */
  total: number;
  size: number;
  /** Links in the batch that no longer need work (preserved or tagged). */
  processed: number;
  /** Alias of processed. */
  completed: number;
  /** Alias of processed. */
  done: number;
  /** Links in the batch that still need work. */
  pending: number;
  /** Alias of pending. */
  remaining: number;
  /** Processed links that finished with no usable preservation. */
  failed: number;
  /** 0-100. */
  percent: number;
  /** Alias of percent. */
  progress: number;
  state: "idle" | "active" | "complete";
  /** Alias of state. */
  status: "idle" | "active" | "complete";
  startedAt: string | null;
  completedAt: string | null;
}

export interface WorkerStats {
  link: {
    pending: number;
    done: number;
    failed: number;
    rotation: WorkerRotationPosition;
    batch: WorkerBatchProgress;
    // Convenience aliases for the admin page and API consumers.
    rotationUserId: number | null;
    rotationNextUserId: number | null;
    batchTotal: number;
    batchProcessed: number;
    batchPending: number;
    batchFailed: number;
    batchPercent: number;
  };
  search: {
    pending: number;
    done: number;
  };
}

export type GetUserByIdResponse = Omit<User, "password"> &
  Partial<{
    subscription: Pick<Subscription, "active" | "quantity"> &
      Partial<Pick<Subscription, "provider">>;
  }> & {
    parentSubscription: {
      active: boolean | undefined;
      user: {
        email: string | null | undefined;
      };
    };
  } & {
    dashboardSections: DashboardSection[];
    hasPassword: boolean;
    hasOAuthAccount: boolean;
    // hasUnIndexedLinks: boolean;
  };
