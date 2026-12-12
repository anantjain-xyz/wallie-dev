const bar = "animate-pulse rounded-content bg-control-hover motion-reduce:animate-none";

export default function WorkspaceAreaLoading() {
  return (
    <div className="min-h-full bg-sheet dark:bg-canvas">
      <div className="mx-auto max-w-[880px] px-4 pt-4 pb-20 sm:px-8 sm:pt-7">
        <div aria-hidden="true" className="mb-3 border-b border-border pb-2 sm:mb-6 sm:pb-3">
          <div className={`h-4 w-20 ${bar}`} />
          <div className={`mt-2 h-7 w-44 ${bar}`} />
          <div className={`mt-2 h-4 w-full max-w-lg ${bar}`} />
        </div>
        <section
          aria-busy="true"
          aria-label="Loading workspace settings"
          className="min-h-96 rounded-content border border-border bg-sheet p-5"
          role="status"
        >
          <div className={`h-5 w-40 ${bar}`} />
          <div className={`mt-4 h-4 w-full max-w-xl ${bar}`} />
          <div className={`mt-8 h-20 ${bar}`} />
        </section>
      </div>
    </div>
  );
}
