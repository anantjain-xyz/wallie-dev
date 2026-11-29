import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { cn } from "@/lib/utils";

export function RunTechnicalDetails({
  className,
  entries,
}: {
  className?: string;
  entries: [label: string, value: string | number | null | undefined][];
}) {
  const recorded = entries.filter(([, value]) => value != null);
  if (!recorded.length) return null;
  return (
    <details className={cn("@container min-w-0 px-4 py-3 sm:px-5", className)}>
      <summary className="type-secondary w-fit cursor-pointer rounded-sm py-3 font-medium text-muted hover:text-foreground sm:py-2">
        Technical details
      </summary>
      <MetadataList className="mt-2 @max-[36rem]:grid-cols-1 @max-[22rem]:[&>div]:grid-cols-1 @max-[22rem]:[&>div]:gap-1">
        {recorded.map(([label, value]) => (
          <MetadataItem
            key={label}
            label={label}
            monospace
            value={
              <code className="select-text [overflow-wrap:anywhere]" translate="no">
                {value}
              </code>
            }
          />
        ))}
      </MetadataList>
    </details>
  );
}
