import { Icon, type IconProps } from "@/components/shared/icons/icon";

/** A push pin, in ArchiveIcon's 16px outline style. `filled` marks a pinned item. */
export function PinIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <Icon {...props}>
      <path
        d="M6 2.75h4M6.75 2.75v3.5L4.75 8.5v1h6.5v-1l-2-2.25v-3.5"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M8 9.5v3.75" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </Icon>
  );
}
