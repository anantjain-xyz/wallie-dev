import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m4.5 6.5 3.5 3.5 3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}
