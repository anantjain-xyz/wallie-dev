"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";

/**
 * A value Wallie shows once (a machine token, a signing secret): one sentence,
 * the boxed value, Copy and Done. Focus moves to Copy when it appears.
 */
export function OneTimeSecret({
  children,
  copiedText,
  copyFailedText,
  copyLabel,
  label,
  onDone,
  sentence,
  value,
}: {
  /** Follows the buttons, e.g. the next step after saving the secret. */
  children?: ReactNode;
  copiedText: string;
  copyFailedText: string;
  copyLabel: string;
  /** Names the region, e.g. "Signing secret". */
  label: string;
  onDone: () => void;
  sentence: ReactNode;
  value: string;
}) {
  const copyButton = useRef<HTMLButtonElement>(null);
  // Copy feedback belongs to the value that was copied: a holder that swaps in another
  // value (the next factory's token) must not say that one was copied too.
  const [feedback, setFeedback] = useState<{ value: string; message: FlashMessage } | null>(null);
  // Done waits for every pending copy, so a failed copy still leaves the value on screen.
  const [copying, setCopying] = useState(false);
  const pendingCopies = useRef(0);

  useEffect(() => {
    copyButton.current?.focus();
  }, []);

  async function copy() {
    pendingCopies.current += 1;
    setCopying(true);
    try {
      await navigator.clipboard.writeText(value);
      setFeedback({ value, message: { kind: "success", text: copiedText } });
    } catch {
      setFeedback({ value, message: { kind: "error", text: copyFailedText } });
    } finally {
      pendingCopies.current -= 1;
      if (pendingCopies.current === 0) setCopying(false);
    }
  }

  return (
    <div aria-label={label} className="min-w-0 space-y-3" role="region">
      <p className="type-secondary text-foreground" role="status">
        {sentence}
      </p>
      <code className="type-code block rounded-content border border-border bg-control-muted p-3 text-foreground select-all [overflow-wrap:anywhere]">
        {value}
      </code>
      <InlineActionMessage message={feedback?.value === value ? feedback.message : null} />
      <div className="flex flex-wrap gap-2">
        <Button
          className="ui-button ui-button-primary"
          onClick={() => void copy()}
          ref={copyButton}
          type="button"
        >
          {copyLabel}
        </Button>
        <Button className="ui-button" disabled={copying} onClick={onDone} type="button">
          Done
        </Button>
      </div>
      {children}
    </div>
  );
}
