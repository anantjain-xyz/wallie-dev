import { iconClassName, type IconProps } from "@/components/shared/icons/icon";

export function MonitorIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={iconClassName(className)}
      fill="none"
      {...props}
    >
      <rect
        x="2.25"
        y="2.75"
        width="11.5"
        height="8"
        rx="1.25"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M5.75 13.5h4.5M8 10.75v2.75"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}
