import { cn } from "@/lib/utils";

const captchaNoticeLinkClassName =
  "underline decoration-border-strong underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground";

type HCaptchaNoticeProps = {
  className?: string;
};

/** Required disclosure for the invisible hCaptcha widget. */
export function HCaptchaNotice({ className }: HCaptchaNoticeProps) {
  return (
    <p className={cn("text-xs leading-4 text-balance text-muted", className)}>
      Protected by hCaptcha. Its{" "}
      <a
        className={captchaNoticeLinkClassName}
        href="https://www.hcaptcha.com/privacy"
        target="_blank"
        rel="noopener noreferrer"
      >
        Privacy Policy
      </a>{" "}
      and{" "}
      <a
        className={captchaNoticeLinkClassName}
        href="https://www.hcaptcha.com/terms"
        target="_blank"
        rel="noopener noreferrer"
      >
        Terms of Service
      </a>{" "}
      apply.
    </p>
  );
}
