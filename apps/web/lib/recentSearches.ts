export type RecentSearch = {
  query: string;
  searchedAt: string;
};

export const MAX_RECENT_SEARCHES = 5;

// Unscoped entries written before recent searches were tied to an account.
// They belong to whoever used this browser last, so they must not be migrated.
const LEGACY_RECENT_SEARCHES_KEY = "recentSearches";

const storageKey = (userId: number) => `recentSearches:${userId}`;

const getStorage = (): Storage | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export const recentSearchesStorageKey = (userId: number) => storageKey(userId);

const isRecentSearch = (entry: unknown): entry is RecentSearch => {
  if (typeof entry !== "object" || entry === null) return false;
  return typeof (entry as Record<string, unknown>).query === "string";
};

export const parseRecentSearches = (raw: string | null): RecentSearch[] => {
  if (!raw) return [];

  try {
    const stored = JSON.parse(raw);
    if (!Array.isArray(stored)) return [];
    return stored.filter(isRecentSearch);
  } catch {
    return [];
  }
};

export const getRecentSearches = (userId: number): RecentSearch[] => {
  const storage = getStorage();
  if (!storage) return [];

  try {
    return parseRecentSearches(storage.getItem(storageKey(userId)));
  } catch {
    return [];
  }
};

const setRecentSearches = (userId: number, recents: RecentSearch[]) => {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.setItem(storageKey(userId), JSON.stringify(recents));
  } catch {
    // Recents are best-effort; storage can be full or blocked.
  }
};

export const addRecentSearch = (
  userId: number,
  query: string
): RecentSearch[] => {
  const trimmed = query.trim();
  if (!trimmed) return getRecentSearches(userId);

  const updated = [
    { query: trimmed, searchedAt: new Date().toISOString() },
    ...getRecentSearches(userId).filter((entry) => entry.query !== trimmed),
  ].slice(0, MAX_RECENT_SEARCHES);

  setRecentSearches(userId, updated);
  return updated;
};

export const removeRecentSearch = (
  userId: number,
  query: string
): RecentSearch[] => {
  const updated = getRecentSearches(userId).filter(
    (entry) => entry.query !== query
  );

  setRecentSearches(userId, updated);
  return updated;
};

export const clearRecentSearches = (userId: number) => {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.removeItem(storageKey(userId));
  } catch {
    // Ignore unavailable storage.
  }
};

export const clearLegacyRecentSearches = () => {
  const storage = getStorage();
  if (!storage) return;

  try {
    storage.removeItem(LEGACY_RECENT_SEARCHES_KEY);
  } catch {
    // Ignore unavailable storage.
  }
};
