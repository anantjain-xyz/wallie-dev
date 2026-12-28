import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function SlidersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M3 4.5h10m-10 7h10M6 3v3m4 4v3"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </Icon>
  );
}
