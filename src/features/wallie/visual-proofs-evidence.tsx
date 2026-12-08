"use client";

import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";

import { TimeDisplay } from "@/components/shared/time-display";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";

import { useBrowserEvidenceHash } from "./browser-evidence-client";
import type { BrowserEvidenceInspectorProps } from "./browser-evidence-contracts";
import { EvidenceDisclosureButton } from "./evidence-disclosure-button";
import { fetchVisualProof, useVisualProofs, visualProofPath } from "./visual-proof-evidence-client";
import {
  isVisualProofHash,
  visualProofAnchor,
  type VisualProofRecord,
} from "./visual-proof-evidence-contracts";

const MAX_VISUAL_PROOF_BYTES = 2 * 1024 * 1024;
const MAX_VISUAL_PROOF_WIDTH = 2560;
const MAX_VISUAL_PROOF_HEIGHT = 8000;

type Preview =
  | { status: "closed" | "loading" | "unavailable" | "expired" | "erased" }
  | { status: "ready"; url: string; width: number; height: number };

async function loadPng(
  path: string,
  expected: { bytes: number; width: number; height: number },
  signal: AbortSignal,
) {
  const response = await fetchVisualProof(path, signal);
  if (typeof response === "string") return response;
  if (!response.ok || response.headers.get("content-type") !== "image/png") return null;
  const blob = await response.blob();
  if (blob.size !== expected.bytes || blob.size < 24 || blob.size > MAX_VISUAL_PROOF_BYTES)
    return null;
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452
  )
    return null;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width === expected.width &&
    height === expected.height &&
    width > 0 &&
    width <= MAX_VISUAL_PROOF_WIDTH &&
    height > 0 &&
    height <= MAX_VISUAL_PROOF_HEIGHT
    ? { blob, width, height }
    : null;
}

export function VisualProofsInspector(scope: BrowserEvidenceInspectorProps) {
  const sectionId = useId();
  const hash = useBrowserEvidenceHash();
  const [open, setOpen] = useState(false);
  const [dismissedHash, setDismissedHash] = useState("");
  const anchorOpen = hash !== dismissedHash && isVisualProofHash(hash);
  const expanded = open || anchorOpen;
  const { result, reset, retry } = useVisualProofs(scope, expanded);

  useEffect(() => {
    if (anchorOpen && Array.isArray(result)) {
      document
        .getElementById(visualProofAnchor(hash.slice("#visual-proof-".length)))
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [anchorOpen, hash, result]);

  const proofs = Array.isArray(result) ? result : [];
  const linkedProofMissing =
    anchorOpen &&
    Array.isArray(result) &&
    !proofs.some((proof) => `#${visualProofAnchor(proof.id)}` === hash);

  return (
    <section className={scope.trial ? "mt-2 min-w-0" : "@container min-w-0"}>
      <EvidenceDisclosureButton
        controls={sectionId}
        expanded={expanded}
        standalone={Boolean(scope.trial)}
        onClick={() => {
          setOpen(!expanded);
          if (expanded) setDismissedHash(hash);
          reset();
        }}
      >
        Visual proofs
      </EvidenceDisclosureButton>
      <div
        id={sectionId}
        hidden={!expanded}
        className={scope.trial ? "mt-3 min-w-0" : "min-w-0 px-1.5 pt-1 pb-3"}
      >
        {expanded && result === null ? (
          <p role="status" className="text-sm text-muted">
            Loading visual proofs…
          </p>
        ) : null}
        {expanded && result === "unavailable" ? (
          <div className="space-y-2">
            <p role="status" className="text-sm text-muted">
              Visual proof evidence is unavailable.
            </p>
            <button type="button" className="ui-button min-h-11" onClick={retry}>
              Retry visual proofs
            </button>
          </div>
        ) : null}
        {linkedProofMissing ? (
          <p role="status" className="text-sm text-muted">
            The linked visual proof is unavailable.
          </p>
        ) : null}
        {expanded && Array.isArray(result) && !proofs.length ? (
          <p role="status" className="text-sm text-muted">
            No visual proofs were captured for this checkpoint.
          </p>
        ) : null}
        {expanded && proofs.length ? (
          <ul
            aria-label="Harness-captured visual proofs"
            className="min-w-0 divide-y divide-border border-y border-border"
          >
            {proofs.map((proof, index) => (
              <VisualProofRecord key={proof.id} proof={proof} scope={scope} number={index + 1} />
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}

function VisualProofRecord({
  proof,
  scope,
  number,
}: {
  proof: VisualProofRecord;
  scope: BrowserEvidenceInspectorProps;
  number: number;
}) {
  const label = proof.label || `Visual proof ${number}`;
  return (
    <li id={visualProofAnchor(proof.id)} className="min-w-0 scroll-mt-24 space-y-3 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="min-w-0 text-sm font-semibold text-foreground [overflow-wrap:anywhere]">
          {label}
        </p>
        <span className="text-xs text-muted">Harness-captured command screenshot</span>
      </div>
      <MetadataList
        className={cn(
          "[overflow-wrap:anywhere]",
          "@max-[36rem]:grid-cols-1 @max-[22rem]:[&>div]:grid-cols-1 @max-[22rem]:[&>div]:gap-1",
        )}
      >
        <MetadataItem label="Evidence key" monospace value={proof.evidence_key} />
        <MetadataItem label="Producing run" monospace value={proof.run_id} />
        <MetadataItem label="Validated commit" monospace value={proof.commitSha} />
        <MetadataItem label="Validation tree" monospace value={proof.treeSha} />
        <MetadataItem label="Dimensions" value={`${proof.width_px}×${proof.height_px}`} />
        <MetadataItem
          label="SHA-256"
          monospace
          value={<span className="break-all">{proof.sha256}</span>}
        />
        <MetadataItem
          label="Recorded"
          value={<TimeDisplay value={proof.created_at} initialNow={proof.created_at} />}
        />
      </MetadataList>
      <VisualProofPreview
        label={label}
        expectedBytes={proof.size_bytes}
        width={proof.width_px}
        height={proof.height_px}
        path={visualProofPath(scope, proof)}
      />
      <a
        className="text-xs text-accent underline"
        href={`${scope.artifactLinkQuery ? `?${scope.artifactLinkQuery}` : ""}#${visualProofAnchor(proof.id)}`}
      >
        Link to visual proof
      </a>
    </li>
  );
}

function VisualProofPreview({
  path,
  expectedBytes,
  width,
  height,
  label,
}: {
  path: string;
  expectedBytes: number;
  width: number;
  height: number;
  label: string;
}) {
  const previewId = useId();
  const [preview, setPreview] = useState<Preview>({ status: "closed" });
  const controller = useRef<AbortController | null>(null);
  const imageUrl = useRef<string | null>(null);
  function clear() {
    controller.current?.abort();
    if (imageUrl.current) URL.revokeObjectURL(imageUrl.current);
    imageUrl.current = null;
  }
  useEffect(() => clear, []);
  const open = preview.status === "loading" || preview.status === "ready";

  async function toggle() {
    clear();
    if (open) {
      setPreview({ status: "closed" });
      return;
    }
    const request = new AbortController();
    controller.current = request;
    setPreview({ status: "loading" });
    try {
      const png = await loadPng(path, { bytes: expectedBytes, width, height }, request.signal);
      if (request.signal.aborted) return;
      if (typeof png === "string") {
        setPreview({ status: png });
        return;
      }
      if (!png) {
        setPreview({ status: "unavailable" });
        return;
      }
      const url = URL.createObjectURL(png.blob);
      imageUrl.current = url;
      setPreview({ status: "ready", url, width: png.width, height: png.height });
    } catch {
      if (!request.signal.aborted) setPreview({ status: "unavailable" });
    }
  }

  return (
    <>
      <button
        type="button"
        className="ui-button min-h-11"
        aria-controls={previewId}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        {open
          ? "Hide screenshot"
          : preview.status === "unavailable"
            ? "Retry screenshot"
            : "View screenshot"}
      </button>
      <div id={previewId} aria-live="polite">
        {preview.status === "loading" ? (
          <p className="text-sm text-muted">Loading screenshot…</p>
        ) : null}
        {preview.status === "unavailable" ? (
          <p className="text-sm text-muted">
            Visual proof unavailable. The capture receipt is still available.
          </p>
        ) : null}
        {preview.status === "expired" || preview.status === "erased" ? (
          <p className="text-sm text-muted">
            {preview.status === "expired"
              ? "This visual proof expired under the workspace retention policy."
              : "This visual proof was erased."}
          </p>
        ) : null}
        {preview.status === "ready" ? (
          <figure className="min-w-0 space-y-2">
            <Image
              unoptimized
              src={preview.url}
              width={preview.width}
              height={preview.height}
              alt={`Visual proof captured for ${label}`}
              className="h-auto max-w-full rounded-md border border-border"
              onError={() => {
                clear();
                setPreview({ status: "unavailable" });
              }}
            />
            <figcaption className="text-xs text-muted">
              Private harness screenshot verified against the recorded digest.
            </figcaption>
          </figure>
        ) : null}
      </div>
    </>
  );
}
