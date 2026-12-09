import {
  ControlsSkeleton,
  ListSheetSkeleton,
  RouteLoadingPage,
} from "@/components/ui/route-loading";
import { SessionsWorkbench } from "@/features/sessions/components/sessions-workbench";

export default function InboxLoading() {
  return (
    <RouteLoadingPage
      className="pt-2 sm:pt-10"
      container={SessionsWorkbench}
      label="Loading inbox"
      title="Inbox"
    >
      <ControlsSkeleton widths={["w-[5.5rem]", "w-24", "w-20"]} />
      <ListSheetSkeleton rows={6} />
    </RouteLoadingPage>
  );
}
