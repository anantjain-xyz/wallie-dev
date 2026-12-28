import Link from "next/link";

/** Shown with the saved key while the Linear connector still waits to be set up with it. */
export function LinearReconnectNotice({ connectorsHref }: { connectorsHref: string }) {
  return (
    <p className="rounded-content border border-warning/25 bg-warning-soft px-3 py-2 text-[13px] leading-5 text-foreground">
      The Linear API key changed, so mapped teams and projects stopped syncing. Reconnect Linear in{" "}
      <Link
        className="whitespace-nowrap text-accent underline underline-offset-2 hover:text-foreground"
        href={connectorsHref}
        prefetch={false}
      >
        Factory → Connectors
      </Link>
      .
    </p>
  );
}
