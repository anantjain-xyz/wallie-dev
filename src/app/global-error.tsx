"use client";

import { Button, ButtonLink } from "@/components/ui/button";
import "./globals.css";

export default function GlobalErrorPage({ reset }: { reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <div aria-hidden="true" data-ambient="" />
        <title>Page couldn’t load | Wallie</title>
        <main className="mx-auto max-w-xl px-4 pt-7 pb-8 sm:pt-20">
          <div className="ui-sheet p-5 sm:p-7">
            <h1 className="type-page-title">Wallie couldn’t load</h1>
            <p className="mt-3 type-body text-muted">
              If this keeps happening, ask your workspace admin for help.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button className="ui-button-primary" type="button" onClick={reset}>
                Try again
              </Button>
              <ButtonLink className="ui-button" href="/recovery" prefetch={false}>
                Get help with a Wallie link
              </ButtonLink>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
