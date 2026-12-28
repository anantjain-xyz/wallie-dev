import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function LogoutIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M6 3.5H4.75A1.25 1.25 0 0 0 3.5 4.75v6.5A1.25 1.25 0 0 0 4.75 12.5H6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path d="M8 8h4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path
        d="m10.5 6 2 2-2 2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Icon>
  );
}
