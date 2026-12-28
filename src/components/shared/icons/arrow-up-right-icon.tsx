import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function ArrowUpRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M5 11 11 5M6 5h5v5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </Icon>
  );
}
