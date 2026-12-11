import { iconClassName, type IconProps } from "@/components/shared/icons/icon";

export function ImageIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={iconClassName(className)}
      fill="none"
      viewBox="0 0 16 16"
      {...props}
    >
      <rect
        x="2"
        y="3"
        width="12"
        height="10"
        rx="1.5"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
      <path
        d="m2.5 11.25 3-2.75 2.5 2 2-1.75 3.5 3"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
      <circle cx="5.75" cy="6.25" r="1" fill="currentColor" />
    </svg>
  );
}
