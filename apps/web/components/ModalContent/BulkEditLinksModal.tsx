import React, { useMemo, useState } from "react";
import CollectionSelection from "@/components/InputSelect/CollectionSelection";
import TagSelection from "@/components/InputSelect/TagSelection";
import useLinkStore from "@/store/links";
import {
  BulkLinkUpdateItemResult,
  LinkIncludingShortenedCollectionAndTags,
} from "@linkwarden/types/global";
import toast from "react-hot-toast";
import Modal from "../Modal";
import { useTranslation } from "next-i18next";
import { useBulkEditLinks } from "@linkwarden/router/links";
import { Button } from "../ui/button";
import { Separator } from "../ui/separator";
import {
  countSuccessfulResults,
  emptyBulkEditResults,
  failedResultIds,
  mergeBulkEditResults,
  successfulResultIds,
  type BulkEditResultsState,
} from "@/lib/client/bulkEditResults";

type UpdatedValues = Pick<
  LinkIncludingShortenedCollectionAndTags,
  "tags" | "collectionId"
>;

type BulkEditPayload = {
  newData: UpdatedValues;
  removePreviousTags: boolean;
};

type Props = {
  // Called when the modal is dismissed. `keepEditMode` is true when rejected
  // links remain selected, so the parent keeps the multi-select toolbar alive.
  onClose: (keepEditMode?: boolean) => void;
};

function BulkEditResultRow({ result }: { result: BulkLinkUpdateItemResult }) {
  const label = result.name?.trim() || result.url?.trim() || `#${result.id}`;

  return (
    <li
      className={`flex items-start gap-2 rounded-lg border p-2.5 ${
        result.success
          ? "border-success/30 bg-success/5"
          : "border-error/30 bg-error/5"
      }`}
      data-testid={`bulk-edit-result-${result.id}`}
      data-success={result.success ? "true" : "false"}
    >
      <i
        className={`bi mt-0.5 text-lg leading-none ${
          result.success
            ? "bi-check-circle-fill text-success"
            : "bi-x-circle-fill text-error"
        }`}
        aria-hidden="true"
      />
      <div className="min-w-0">
        <p className="truncate text-sm font-medium" title={label}>
          {label}
        </p>
        {!result.success && result.message && (
          <p className="mt-0.5 break-words text-xs text-error">
            {result.message}
          </p>
        )}
      </div>
    </li>
  );
}

export default function BulkEditLinksModal({ onClose }: Props) {
  const { t } = useTranslation();
  const { selectedIds, selectionCount, removeSelected } = useLinkStore();
  const [submitLoader, setSubmitLoader] = useState(false);
  const [removePreviousTags, setRemovePreviousTags] = useState(false);
  const [updatedValues, setUpdatedValues] = useState<UpdatedValues>({
    tags: [],
  });
  const [resultsState, setResultsState] = useState<BulkEditResultsState>(
    emptyBulkEditResults()
  );
  const [lastPayload, setLastPayload] = useState<BulkEditPayload | null>(null);

  const updateLinks = useBulkEditLinks();

  const failedIds = useMemo(
    () => failedResultIds(resultsState),
    [resultsState]
  );
  const succeededCount = useMemo(
    () => countSuccessfulResults(resultsState),
    [resultsState]
  );
  const hasResults = resultsState.order.length > 0;
  const hasFailures = failedIds.length > 0;

  const setCollection = (e: any) => {
    const collectionId = e?.value || null;
    setUpdatedValues((prevValues) => ({ ...prevValues, collectionId }));
  };

  const setTags = (e: any) => {
    const tags = e.map((tag: any) => ({ name: tag.label }));
    setUpdatedValues((prevValues) => ({ ...prevValues, tags }));
  };

  const runBatch = async (ids: number[], payload: BulkEditPayload) => {
    if (submitLoader || ids.length === 0) return;

    setSubmitLoader(true);
    const loadToast = toast.loading(t("updating"));

    try {
      const result = await updateLinks.mutateAsync({
        links: ids.map((id) => ({ id })),
        newData: payload.newData,
        removePreviousTags: payload.removePreviousTags,
      });

      // Merge so retried items update in place while earlier successes stay listed.
      setResultsState((previous) =>
        mergeBulkEditResults(previous, result.results)
      );

      // Only confirmed successes leave the selection; rejected links stay put.
      const succeededIds = successfulResultIds(result.results);
      if (succeededIds.length > 0) removeSelected(succeededIds);

      setLastPayload(payload);
      toast.dismiss(loadToast);

      if (result.failed === 0) {
        toast.success(
          t("bulk_edit_all_succeeded", { count: result.succeeded })
        );
      } else if (result.succeeded > 0) {
        toast(
          t("bulk_edit_partial_summary", {
            succeeded: result.succeeded,
            failed: result.failed,
          }),
          {
            icon: (
              <i
                className="bi bi-exclamation-triangle-fill text-warning"
                aria-hidden="true"
              />
            ),
          }
        );
      } else {
        toast.error(
          t("bulk_edit_all_failed_summary", { count: result.failed })
        );
      }
    } catch (error) {
      toast.dismiss(loadToast);
      toast.error(error instanceof Error ? error.message : t("warning"));
    } finally {
      setSubmitLoader(false);
    }
  };

  // The form always acts on whatever remains selected: after a partial result
  // the store holds exactly the links that failed, so re-saving with adjusted
  // move/tag settings retries only those.
  const submitForm = () => {
    const ids = Object.keys(selectedIds).map(Number);
    void runBatch(ids, { newData: updatedValues, removePreviousTags });
  };

  const retryFailed = () => {
    if (!lastPayload) return;
    void runBatch(failedIds, lastPayload);
  };

  const handleClose = () => {
    onClose(hasFailures);
  };

  return (
    <Modal toggleModal={handleClose} dismissible={!submitLoader}>
      <p className="text-xl font-thin">
        {selectionCount === 1
          ? t("edit_link")
          : t("edit_links", { count: selectionCount })}
      </p>
      <Separator className="my-3" />

      <div className="mt-2">
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <p className="mb-2">{t("move_to_collection")}</p>
            <CollectionSelection
              showDefaultValue={false}
              onChange={setCollection}
              creatable={false}
            />
          </div>

          <div>
            <p className="mb-2">{t("add_tags")}</p>
            <TagSelection onChange={setTags} />
          </div>
        </div>
        <div className="sm:ml-auto w-1/2 p-3">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="checkbox checkbox-primary"
              checked={removePreviousTags}
              onChange={(e) => setRemovePreviousTags(e.target.checked)}
            />
            {t("remove_previous_tags")}
          </label>
        </div>
      </div>

      {hasResults && (
        <div
          className="mt-2 rounded-lg border border-base-content/10 bg-base-200/50 p-3"
          data-testid="bulk-edit-results"
        >
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <p className="text-sm font-medium mr-auto">
              {t("bulk_edit_results_title")}
            </p>
            <span className="badge badge-success gap-1">
              <i className="bi-check-circle-fill" aria-hidden="true" />
              {t("bulk_edit_succeeded_count", { count: succeededCount })}
            </span>
            <span className="badge badge-error gap-1">
              <i className="bi-x-circle-fill" aria-hidden="true" />
              {t("bulk_edit_failed_count", { count: failedIds.length })}
            </span>
          </div>

          <ul
            className="flex max-h-48 flex-col gap-2 overflow-y-auto pr-1 sm:max-h-60"
            aria-label={t("bulk_edit_results_title")}
          >
            {resultsState.order.map((id) => (
              <BulkEditResultRow key={id} result={resultsState.byId[id]} />
            ))}
          </ul>

          {hasFailures && (
            <p className="mt-2 text-xs text-neutral">
              {t("bulk_edit_failed_kept_hint")}
            </p>
          )}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        {hasResults && (
          <Button
            variant="ghost"
            onClick={handleClose}
            disabled={submitLoader}
            data-testid="bulk-edit-done"
          >
            {t("done")}
          </Button>
        )}

        {hasFailures && (
          <Button
            variant="outline"
            onClick={retryFailed}
            disabled={submitLoader}
            data-testid="bulk-edit-retry-failed"
          >
            <i
              className={`bi bi-arrow-repeat ${
                submitLoader ? "animate-spin" : ""
              }`}
              aria-hidden="true"
            />
            {t("retry_failed", { count: failedIds.length })}
          </Button>
        )}

        <Button
          variant="primary"
          onClick={submitForm}
          disabled={submitLoader || selectionCount === 0}
          data-testid="bulk-edit-save"
        >
          {submitLoader && (
            <i className="bi bi-arrow-repeat animate-spin" aria-hidden="true" />
          )}
          {t("save_changes")}
        </Button>
      </div>
    </Modal>
  );
}
