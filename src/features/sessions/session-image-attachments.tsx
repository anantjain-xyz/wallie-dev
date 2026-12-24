"use client";

import Image from "next/image";
import { useRef, type ReactNode } from "react";

import { ImageIcon } from "@/components/shared/icons/image-icon";
import { Spinner } from "@/components/shared/spinner";
import { Button } from "@/components/ui/button";

export type SessionImageDraft = {
  attachmentId?: string;
  clientId: string;
  error?: string;
  refreshAfter?: number;
  file: File;
  fileName: string;
  previewUrl: string;
  sizeBytes: number;
  status: "error" | "local" | "ready" | "removing" | "uploading";
};

type SessionImageAttachmentsProps = {
  /** Other attach actions shown beside “Add images”. */
  actions?: ReactNode;
  disabled: boolean;
  images: SessionImageDraft[];
  maxImages: number;
  onFiles: (files: File[]) => void;
  onRemove: (clientId: string) => void;
  onRetry: (clientId: string) => void;
  /** Controls pushed to the far end of the action row, apart from the attach actions. */
  trailingActions?: ReactNode;
};

export function SessionImageAttachments({
  actions,
  disabled,
  images,
  maxImages,
  onFiles,
  onRemove,
  onRetry,
  trailingActions,
}: SessionImageAttachmentsProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const atLimit = images.length >= maxImages;

  function acceptFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    onFiles(Array.from(fileList));
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div aria-label="Attachments" className="border-t border-border" role="group">
      {images.length > 0 ? (
        <ul className="space-y-2 px-2 pt-2" aria-live="polite">
          {images.map((image) => (
            <li
              className="flex items-center gap-3 rounded-content border border-border bg-control-muted/40 p-2"
              key={image.clientId}
            >
              <Image
                alt={`Preview of ${image.fileName}`}
                className="h-12 w-12 shrink-0 rounded-content border border-border object-cover"
                height={48}
                src={image.previewUrl}
                unoptimized
                width={48}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-medium text-foreground">{image.fileName}</p>
                <p className="type-label text-muted">
                  {formatBytes(image.sizeBytes)} · {statusLabel(image.status)}
                </p>
                {image.error ? <p className="mt-1 text-xs text-danger">{image.error}</p> : null}
              </div>
              {image.status === "uploading" || image.status === "removing" ? (
                <Spinner className="h-4 w-4 shrink-0" label={statusLabel(image.status)} />
              ) : (
                <div className="flex shrink-0 items-center gap-1">
                  {image.status === "error" ? (
                    <Button
                      aria-label={`Retry ${image.fileName}`}
                      className="ui-button px-2 py-1 text-xs"
                      disabled={disabled}
                      onClick={() => onRetry(image.clientId)}
                      type="button"
                    >
                      Retry
                    </Button>
                  ) : null}
                  <Button
                    aria-label={`Remove ${image.fileName}`}
                    className="ui-button px-2 py-1 text-xs"
                    disabled={disabled}
                    onClick={() => onRemove(image.clientId)}
                    type="button"
                  >
                    Remove
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-1 p-1.5">
        <label
          className="ui-composer-action ui-touch-target cursor-pointer focus-within:ring-2 focus-within:ring-primary"
          aria-disabled={disabled || atLimit}
        >
          <ImageIcon />
          Add images
          <input
            ref={inputRef}
            accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
            className="sr-only"
            disabled={disabled || atLimit}
            multiple
            onChange={(event) => acceptFiles(event.currentTarget.files)}
            type="file"
          />
        </label>
        {actions}
        {atLimit ? <span className="type-label px-1 text-muted">5-image limit reached</span> : null}
        {trailingActions ? (
          <div className="ms-auto flex flex-wrap items-center gap-1" data-composer-trailing="">
            {trailingActions}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusLabel(status: SessionImageDraft["status"]) {
  switch (status) {
    case "error":
      return "Needs attention";
    case "local":
      return "Will reupload";
    case "ready":
      return "Ready";
    case "removing":
      return "Removing image";
    case "uploading":
      return "Uploading image";
  }
}
