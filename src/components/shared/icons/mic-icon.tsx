import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function MicIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect
        x="6"
        y="2"
        width="4"
        height="7"
        rx="2"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
      <path
        d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2M5.75 14h4.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </Icon>
  );
}
