import { iconClassName, type IconProps } from "@/components/shared/icons/icon";

export function FactoryIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={iconClassName(className)}
      fill="none"
      viewBox="0 0 16 16"
      {...props}
    >
      <path
        d="M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </svg>
  );
}
