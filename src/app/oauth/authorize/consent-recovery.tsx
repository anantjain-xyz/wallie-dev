import { EntryPage } from "@/components/auth/entry-page";
import { Button, ButtonLink } from "@/components/ui/button";
import { switchAccountLabel } from "@/lib/auth-copy";
import { loginPath } from "@/lib/routes";

export function ConsentRecovery({
  resumePath,
  signedOut = false,
}: {
  resumePath?: string;
  signedOut?: boolean;
}) {
  return (
    <EntryPage title="Couldn’t open the access request">
      <p className="type-body max-w-[58ch] text-foreground">
        {signedOut && !resumePath
          ? "Sign in to Wallie, then return to the app to start a new connection."
          : "Return to the app that requested access and connect again."}
      </p>
      {resumePath ? (
        <form action="/auth/signout" method="post" className="space-y-2">
          <input type="hidden" name="next" value={resumePath} />
          <input type="hidden" name="switchAccount" value="1" />
          <p className="type-secondary text-muted">
            If you’re signed in as the wrong person, switch accounts to retry this request.
          </p>
          <Button className="ui-button min-h-11" type="submit">
            {switchAccountLabel}
          </Button>
        </form>
      ) : signedOut ? (
        <ButtonLink className="ui-button-primary min-h-11" href={loginPath()}>
          Sign in to Wallie
        </ButtonLink>
      ) : null}
    </EntryPage>
  );
}
