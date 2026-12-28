import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function ArrowRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M3.5 8h9M9 4.5 12.5 8 9 11.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </Icon>
  );
}
