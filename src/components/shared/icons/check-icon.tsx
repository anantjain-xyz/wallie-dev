import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="m3.5 8.25 3 3 6-6.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}
