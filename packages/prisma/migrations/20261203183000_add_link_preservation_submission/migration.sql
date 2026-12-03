-- AlterTable: one JSON record per link describing the latest preservation
-- submission (per-format outcomes and understandable failure reasons).
ALTER TABLE "Link" ADD COLUMN "preservation" JSONB;
