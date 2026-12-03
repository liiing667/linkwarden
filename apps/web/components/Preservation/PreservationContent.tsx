import React, { useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { useRouter } from "next/router";
import { useTranslation } from "next-i18next";
import { BeatLoader } from "react-spinners";
import toast from "react-hot-toast";
import getPreservedFormatUrl from "@linkwarden/lib/getPreservedFormatUrl";
import { useConfig } from "@linkwarden/router/config";
import { useUpdateArchive } from "@linkwarden/router/links";
import usePermissions from "@/hooks/usePermissions";
import ReadableView from "@/components/Preservation/ReadableView";
import { PreservationSkeleton } from "../Skeletons";
import { Button } from "@/components/ui/button";
import {
  LinkIncludingShortenedCollectionAndTags,
  ArchivedFormat,
} from "@linkwarden/types/global";
import {
  formatAvailable,
  getFormatFailureReason,
} from "@linkwarden/lib/formatStats";
import getLinkTypeFromFormat from "@linkwarden/lib/getLinkTypeFromFormat";

type Props = {
  link?: LinkIncludingShortenedCollectionAndTags;
  format?: ArchivedFormat;
};

const ALL_FORMATS = [
  ArchivedFormat.readability,
  ArchivedFormat.monolith,
  ArchivedFormat.jpeg,
  ArchivedFormat.png,
  ArchivedFormat.pdf,
];

// Direct visits to /preserved/[id] carry no ?format=. Land on the first
// format that actually has a preserved file instead of always assuming
// readability (which may be the one format that failed).
const resolvePreferredFormat = (
  link?: LinkIncludingShortenedCollectionAndTags
): ArchivedFormat => {
  if (!link) return ArchivedFormat.readability;
  if (formatAvailable(link, "readable")) return ArchivedFormat.readability;
  if (formatAvailable(link, "monolith")) return ArchivedFormat.monolith;
  if (formatAvailable(link, "image"))
    return link.image?.endsWith("png")
      ? ArchivedFormat.png
      : ArchivedFormat.jpeg;
  if (formatAvailable(link, "pdf")) return ArchivedFormat.pdf;
  return ArchivedFormat.readability;
};

export const PreservationContent: React.FC<Props> = ({ link, format }) => {
  const router = useRouter();
  const { t } = useTranslation();
  const {
    data: config,
    isLoading: isConfigLoading,
    error: configError,
  } = useConfig();

  const [pdfLoaded, setPdfLoaded] = useState(false);
  const [monolithLoaded, setMonolithLoaded] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [monolithUrl, setMonolithUrl] = useState<string | null>(null);
  const [monolithError, setMonolithError] = useState<string | null>(null);
  const prevFormatRef = useRef<ArchivedFormat | undefined>(undefined);

  const [currentFormat, setCurrentFormat] = useState<ArchivedFormat>(
    Number.isFinite(format) ? format : ArchivedFormat.readability
  );

  useEffect(() => {
    if (!router.isReady) return;

    if (router.query.format) {
      const query = Number(router.query.format as string);
      if (ALL_FORMATS.includes(query)) {
        setCurrentFormat(query);
        return;
      }
    }

    if (format !== undefined && Number.isFinite(format)) {
      setCurrentFormat(format);
      return;
    }

    setCurrentFormat(resolvePreferredFormat(link));
  }, [router.query.format, router.isReady, format, link]);

  const permissions = usePermissions(link?.collection?.id as number);
  const updateArchiveMutation = useUpdateArchive();
  const canRetryFormat =
    permissions === true || Boolean(permissions?.canUpdate);

  const handleRetryFormat = async () => {
    if (!link?.id || updateArchiveMutation.isPending) return;

    const load = toast.loading(t("sending_request"));
    try {
      await updateArchiveMutation.mutateAsync(link.id as number);
      toast.success(t("link_being_archived"));
    } catch (error: any) {
      toast.error(error?.message || t("refresh_preserved_formats"));
    } finally {
      toast.dismiss(load);
    }
  };

  useEffect(() => {
    if (prevFormatRef.current !== currentFormat) {
      setPdfLoaded(false);
      setMonolithLoaded(false);
      setImageLoaded(false);
      prevFormatRef.current = currentFormat;
    }
  }, [currentFormat]);

  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    if (img.complete && img.naturalWidth > 0) {
      setImageLoaded(true);
    }
  }, [currentFormat, link?.id, link?.updatedAt]);

  useEffect(() => {
    let isCancelled = false;

    if (!link?.id || currentFormat !== ArchivedFormat.monolith) {
      setMonolithUrl(null);
      setMonolithError(null);
      return () => {
        isCancelled = true;
      };
    }

    if (configError) {
      setMonolithUrl(null);
      setMonolithError("Failed to load archived format.");
      return () => {
        isCancelled = true;
      };
    }

    if (isConfigLoading) {
      return () => {
        isCancelled = true;
      };
    }

    if (!config?.USER_CONTENT_DOMAIN) {
      setMonolithError(null);
      setMonolithUrl(
        `/api/v1/archives/${link.id}?format=${ArchivedFormat.monolith}&_=${link.updatedAt}`
      );
      return () => {
        isCancelled = true;
      };
    }

    setMonolithLoaded(false);
    setMonolithUrl(null);
    setMonolithError(null);

    getPreservedFormatUrl({
      tokenEndpoint: "/api/v1/preserved/token",
      linkId: link.id,
      format: ArchivedFormat.monolith,
      requestInit: {
        cache: "no-store",
      },
    })
      .then((url) => {
        if (!isCancelled) {
          setMonolithUrl(url);
        }
      })
      .catch((error) => {
        if (!isCancelled) {
          setMonolithError(
            error instanceof Error
              ? error.message
              : "Failed to load archived format."
          );
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [
    config?.USER_CONTENT_DOMAIN,
    configError,
    currentFormat,
    isConfigLoading,
    link?.id,
    link?.updatedAt,
  ]);

  if (!link?.id) return null;

  const renderFormat = () => {
    switch (currentFormat) {
      case ArchivedFormat.readability:
        return (
          <div className="overflow-auto w-full h-full">
            <ReadableView link={link} />
          </div>
        );

      case ArchivedFormat.monolith:
        return (
          <>
            {!monolithLoaded && !monolithError && (
              <PreservationSkeleton className="max-w-screen-lg h-[calc(100vh-3.1rem)]" />
            )}
            {monolithError ? (
              <div className="w-full h-[calc(100vh-3.1rem)] flex flex-col justify-center p-10">
                <p className="text-center text-2xl font-bold">Error</p>
                <p className="text-center text-lg">{monolithError}</p>
              </div>
            ) : (
              monolithUrl && (
                <iframe
                  src={monolithUrl}
                  sandbox=""
                  referrerPolicy="no-referrer"
                  className={clsx(
                    "w-full border-none h-[calc(100vh-3.1rem)]",
                    monolithLoaded ? "block" : "hidden"
                  )}
                  onLoad={() => setMonolithLoaded(true)}
                />
              )
            )}
          </>
        );

      case ArchivedFormat.pdf:
        return (
          <>
            {!pdfLoaded && (
              <PreservationSkeleton className="max-w-screen-lg h-[calc(100vh-3.1rem)]" />
            )}
            <iframe
              src={`/api/v1/archives/${link.id}?format=${ArchivedFormat.pdf}&_=${link.updatedAt}`}
              className={clsx(
                "w-full border-none h-[calc(100vh-3.1rem)]",
                pdfLoaded ? "block" : "hidden"
              )}
              onLoad={() => setPdfLoaded(true)}
            />
          </>
        );

      case ArchivedFormat.png:
      case ArchivedFormat.jpeg:
        return (
          <>
            {!imageLoaded && (
              <PreservationSkeleton className="max-w-screen-lg h-[calc(100vh-3.1rem)]" />
            )}
            <div
              className={clsx(
                "overflow-auto flex items-start",
                imageLoaded && "h-[calc(100vh-3.1rem)]"
              )}
            >
              <img
                alt=""
                ref={imgRef}
                src={`/api/v1/archives/${link.id}?format=${currentFormat}&_=${link.updatedAt}`}
                className={clsx("w-fit mx-auto", !imageLoaded && "hidden")}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  setImageLoaded(true);
                  setTimeout(() => {
                    if (img.naturalHeight < window.innerHeight) {
                      img.parentElement?.classList.replace(
                        "items-start",
                        "items-center"
                      );
                    }
                  }, 1);
                }}
                loading="eager"
              />
            </div>
          </>
        );

      default:
        return null;
    }
  };

  return (
    <div className="relative bg-base-200">
      {formatAvailable(link, getLinkTypeFromFormat(currentFormat)) ? (
        renderFormat()
      ) : (
        <div
          className={`w-full h-[calc(100vh-3.1rem)] flex flex-col justify-center p-10`}
        >
          {(() => {
            const formatKey = getLinkTypeFromFormat(currentFormat);
            const failureReason = getFormatFailureReason(link, formatKey);
            const markedUnavailable = link[formatKey] === "unavailable";

            if (failureReason || markedUnavailable) {
              return (
                <div className="max-w-xl mx-auto flex flex-col items-center text-center gap-3">
                  <p className="text-center text-2xl font-bold">
                    {t("preservation_format_unavailable")}
                  </p>
                  {failureReason ? (
                    <p className="text-center text-base text-error whitespace-pre-wrap">
                      {failureReason}
                    </p>
                  ) : (
                    <p className="text-center text-lg">
                      {t("format_not_available")}
                    </p>
                  )}
                  <p className="text-center text-sm text-neutral">
                    {t("preservation_retry_keeps_successes")}
                  </p>
                  {canRetryFormat && (
                    <Button
                      onClick={handleRetryFormat}
                      disabled={updateArchiveMutation.isPending}
                      className="mt-2"
                    >
                      <i className="bi-arrow-clockwise mr-2" />
                      {t("retry_preservation")}
                    </Button>
                  )}
                </div>
              );
            }

            return (
              <>
                <BeatLoader
                  color="oklch(var(--p))"
                  className="mx-auto mb-3"
                  size={30}
                />
                <p className="text-center text-xl">
                  {t("preservation_in_queue")}
                </p>
                <p className="text-center text-lg">{t("check_back_later")}</p>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
};
