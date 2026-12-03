import React, { useState } from "react";
import Modal from "../Modal";
import { Button } from "@/components/ui/button";
import { useTranslation } from "next-i18next";
import toast from "react-hot-toast";
import { Separator } from "../ui/separator";
import { useMoveCollections } from "@linkwarden/router/collections";
import CollectionSelection from "../InputSelect/CollectionSelection";

type Props = {
  onClose: () => void;
  selectedCollections: number[];
  setSelectedCollections: (collections: number[]) => void;
};

export default function MoveCollectionsModal({
  onClose,
  selectedCollections,
  setSelectedCollections,
}: Props) {
  const { t } = useTranslation();

  const [destination, setDestination] = useState<number | "root" | null>(null);
  const moveCollections = useMoveCollections();

  const move = async () => {
    if (destination === null) {
      return toast.error(t("choose_a_collection"));
    }

    const load = toast.loading(t("updating"));

    // One request for the whole selection. If any collection can't move, the
    // server leaves every tree as it was and the list refetches below.
    await moveCollections.mutateAsync(
      selectedCollections.map((id) => ({ id, parentId: destination })),
      {
        onSettled: (data, error) => {
          toast.dismiss(load);

          if (error) {
            toast.error(error.message);
          } else {
            setSelectedCollections([]);
            onClose();
            toast.success(t("updated"));
          }
        },
      }
    );
  };

  return (
    <Modal toggleModal={onClose}>
      <p className="text-xl font-thin">
        {selectedCollections.length === 1
          ? t("move_collection")
          : t("move_collections", { count: selectedCollections.length })}
      </p>

      <Separator className="my-3" />

      <div className="flex flex-col gap-3">
        <p>{t("move_collections_instruction")}</p>

        <CollectionSelection
          creatable={false}
          showDefaultValue={false}
          onChange={(option: any) => setDestination(option?.value ?? null)}
        />

        <Button
          variant="ghost"
          className="mr-auto px-0 text-neutral"
          onClick={() => setDestination("root")}
        >
          <i className="bi-arrow-up-square text-xl" />
          {t("move_to_top_level")}
        </Button>

        <div className="flex gap-2 ml-auto">
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" onClick={move}>
            <i className="bi-folder-symlink text-xl" />
            {t("move_to_collection")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
