import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function XIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m4.5 4.5 7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path d="m11.5 4.5-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </Icon>
  );
}
