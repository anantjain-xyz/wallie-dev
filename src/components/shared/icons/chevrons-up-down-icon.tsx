import { iconClassName, type IconProps } from "@/components/shared/icons/icon";

export function ChevronsUpDownIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={iconClassName(className)}
      fill="none"
      viewBox="0 0 16 16"
      {...props}
    >
      <path
        d="m5.5 6 2.5-2.5L10.5 6M5.5 10 8 12.5 10.5 10"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.35"
      />
    </svg>
  );
}
