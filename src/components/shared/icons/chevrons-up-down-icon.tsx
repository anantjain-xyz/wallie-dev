import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function ChevronsUpDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m5.5 6 2.5-2.5L10.5 6M5.5 10 8 12.5 10.5 10"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.35"
      />
    </Icon>
  );
}
