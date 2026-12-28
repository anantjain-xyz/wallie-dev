import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function MonitorIcon(props: IconProps) {
  return (
    <Icon {...props}>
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
    </Icon>
  );
}
