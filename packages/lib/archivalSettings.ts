import { isArchivalTag } from "./isArchivalTag";

/**
 * The per-format preservation switches that decide which artifacts a run
 * should produce. Mirrors `ArchivalSettings` minus the AI-tagging flag.
 */
export interface ArchivalFormatFlags {
  archiveAsScreenshot: boolean;
  archiveAsMonolith: boolean;
  archiveAsPDF: boolean;
  archiveAsReadable: boolean;
  archiveAsWaybackMachine: boolean;
}

interface ArchivalTagLike {
  archiveAsScreenshot?: boolean | null;
  archiveAsMonolith?: boolean | null;
  archiveAsPDF?: boolean | null;
  archiveAsReadable?: boolean | null;
  archiveAsWaybackMachine?: boolean | null;
}

interface ArchiveOwnerDefaults extends ArchivalTagLike {}

export interface ArchivalSettingsSource {
  tags?: ArchivalTagLike[] | null;
  collection?: {
    owner?: ArchiveOwnerDefaults | null;
  } | null;
}

const allFalse: ArchivalFormatFlags = {
  archiveAsScreenshot: false,
  archiveAsMonolith: false,
  archiveAsPDF: false,
  archiveAsReadable: false,
  archiveAsWaybackMachine: false,
};

/**
 * Resolve which formats a link should be preserved as. Archival tags win when
 * the link carries any tag that participates in archival settings; otherwise
 * the collection owner's account defaults are used.
 *
 * This is the single source of truth shared by the worker run and the web
 * retry endpoint so a retry targets exactly the formats the current settings
 * ask for.
 */
export function getArchivalFormatSettings(
  link: ArchivalSettingsSource
): ArchivalFormatFlags {
  const archivalTags = (link.tags ?? []).filter(isArchivalTag);

  if (archivalTags.length > 0) {
    return {
      archiveAsScreenshot: archivalTags.some((tag) => tag.archiveAsScreenshot),
      archiveAsMonolith: archivalTags.some((tag) => tag.archiveAsMonolith),
      archiveAsPDF: archivalTags.some((tag) => tag.archiveAsPDF),
      archiveAsReadable: archivalTags.some((tag) => tag.archiveAsReadable),
      archiveAsWaybackMachine: archivalTags.some(
        (tag) => tag.archiveAsWaybackMachine
      ),
    };
  }

  const owner = link.collection?.owner;
  if (!owner) return { ...allFalse };

  return {
    archiveAsScreenshot: Boolean(owner.archiveAsScreenshot),
    archiveAsMonolith: Boolean(owner.archiveAsMonolith),
    archiveAsPDF: Boolean(owner.archiveAsPDF),
    archiveAsReadable: Boolean(owner.archiveAsReadable),
    archiveAsWaybackMachine: Boolean(owner.archiveAsWaybackMachine),
  };
}
