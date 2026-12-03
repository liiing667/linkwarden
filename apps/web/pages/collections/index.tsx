import CollectionGrid, {
  CollectionGridSection,
} from "@/components/CollectionGrid";
import { ReactElement, useMemo, useState } from "react";
import MainLayout from "@/layouts/MainLayout";
import { useSession } from "next-auth/react";
import SortDropdown from "@/components/SortDropdown";
import { Sort } from "@linkwarden/types/global";
import NewCollectionModal from "@/components/ModalContent/NewCollectionModal";
import PageHeader from "@/components/PageHeader";
import getServerSideProps from "@/lib/client/getServerSideProps";
import { useTranslation } from "next-i18next";
import { useCollections } from "@linkwarden/router/collections";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NextPageWithLayout } from "../_app";
import MoveCollectionsModal from "@/components/ModalContent/MoveCollectionsModal";

const Page: NextPageWithLayout = () => {
  const { t } = useTranslation();
  const { data: collections = [], isLoading } = useCollections();
  const [sortBy, setSortBy] = useState<Sort>(Sort.DateNewestFirst);
  const [editMode, setEditMode] = useState(false);
  const [selectedCollections, setSelectedCollections] = useState<number[]>([]);
  const [moveCollectionsModal, setMoveCollectionsModal] = useState(false);

  const { data } = useSession();

  const sortKey: Sort =
    typeof sortBy === "string" ? (Number(sortBy) as Sort) : sortBy;

  const compare = useMemo(() => {
    switch (sortKey) {
      case Sort.NameAZ:
        return (a: any, b: any) => a.name.localeCompare(b.name);
      case Sort.NameZA:
        return (a: any, b: any) => b.name.localeCompare(a.name);
      case Sort.DateOldestFirst:
        return (a: any, b: any) =>
          new Date(a.createdAt as string).getTime() -
          new Date(b.createdAt as string).getTime();
      case Sort.DateNewestFirst:
      default:
        return (a: any, b: any) =>
          new Date(b.createdAt as string).getTime() -
          new Date(a.createdAt as string).getTime();
    }
  }, [sortKey]);

  const sortedCollections = useMemo(
    () => [...collections].sort(compare),
    [collections, compare]
  );

  const userId = data?.user.id;

  const ownedRootCollections = useMemo(
    () =>
      sortedCollections.filter(
        (e) => e.ownerId === userId && e.parentId === null
      ),
    [sortedCollections, userId]
  );

  const toggleSelection = (id: number) => {
    setSelectedCollections((current) =>
      current.includes(id)
        ? current.filter((collectionId) => collectionId !== id)
        : [...current, id]
    );
  };

  const sections = useMemo<CollectionGridSection[]>(
    () => [
      {
        collections: ownedRootCollections,
        gap: 12,
        selectable: editMode,
        selectedIds: selectedCollections,
        onSelect: toggleSelection,
      },
      {
        header: (
          <PageHeader
            icon={"bi-folder"}
            title={t("other_collections")}
            description={t("other_collections_desc")}
          />
        ),
        collections: sortedCollections.filter((e) => e.ownerId !== userId),
        gap: 20,
      },
    ],
    [
      sortedCollections,
      userId,
      t,
      ownedRootCollections,
      editMode,
      selectedCollections,
    ]
  );

  const [newCollectionModal, setNewCollectionModal] = useState(false);

  return (
    <div className="p-3 flex flex-col gap-5 w-full h-full">
      <div className="flex justify-between">
        <div className="flex items-center gap-3">
          <PageHeader
            icon={"bi-folder"}
            title={t("collections")}
            description={t("collections_you_own")}
          />
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setNewCollectionModal(true)}
                >
                  <i className="bi-plus-lg text-xl text-neutral"></i>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <p>{t("new_collection")}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  title={t("edit")}
                  aria-label={t("edit")}
                  onClick={() => {
                    setEditMode((current) => !current);
                    setSelectedCollections([]);
                  }}
                  className={
                    editMode ? "bg-primary/20 hover:bg-primary/20" : ""
                  }
                >
                  <i className="bi-pencil-fill text-neutral text-xl" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <p>{t("edit")}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
        <div className="flex gap-3 justify-end">
          <div className="relative mt-2">
            <SortDropdown sortBy={sortBy} setSort={setSortBy} t={t} />
          </div>
        </div>
      </div>

      {editMode && ownedRootCollections.length > 0 && (
        <div className="w-full flex justify-between items-center min-h-[32px]">
          <div className="flex gap-3 ml-3">
            <input
              type="checkbox"
              className="checkbox checkbox-primary"
              onChange={() => {
                if (selectedCollections.length === ownedRootCollections.length)
                  setSelectedCollections([]);
                else
                  setSelectedCollections(
                    ownedRootCollections.map(
                      (collection) => collection.id as number
                    )
                  );
              }}
              checked={
                selectedCollections.length === ownedRootCollections.length &&
                ownedRootCollections.length > 0
              }
            />
            {selectedCollections.length > 0 ? (
              <span>
                {selectedCollections.length === 1
                  ? t("collection_selected")
                  : t("collections_selected", {
                      count: selectedCollections.length,
                    })}
              </span>
            ) : (
              <span>{t("nothing_selected")}</span>
            )}
          </div>
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={selectedCollections.length === 0}
                  title={t("move_to_collection")}
                  aria-label={t("move_to_collection")}
                  onClick={() => setMoveCollectionsModal(true)}
                >
                  <i className="bi-folder-symlink text-neutral text-xl" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{t("move_to_collection")}</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      )}

      {!isLoading && collections && !collections[0] ? (
        <div
          style={{ flex: "1 1 auto" }}
          className="flex flex-col gap-2 justify-center h-full w-full mx-auto p-10"
        >
          <p className="text-center text-xl">
            {t("create_your_first_collection")}
          </p>
          <p className="text-center mx-auto max-w-96 w-fit text-neutral text-sm">
            {t("create_your_first_collection_desc")}
          </p>
          <Button
            className="mx-auto mt-5"
            variant="primary"
            onClick={() => setNewCollectionModal(true)}
          >
            <i className="bi-plus-lg text-xl mr-2" />
            {t("new_collection")}
          </Button>
        </div>
      ) : (
        <CollectionGrid sections={sections} />
      )}
      {newCollectionModal && (
        <NewCollectionModal onClose={() => setNewCollectionModal(false)} />
      )}
      {moveCollectionsModal && (
        <MoveCollectionsModal
          onClose={() => setMoveCollectionsModal(false)}
          selectedCollections={selectedCollections}
          setSelectedCollections={setSelectedCollections}
        />
      )}
    </div>
  );
};

Page.getLayout = function getLayout(page: ReactElement<any>) {
  return <MainLayout>{page}</MainLayout>;
};

export default Page;

export { getServerSideProps };
