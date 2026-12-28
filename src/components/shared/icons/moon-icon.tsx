import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function MoonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M11.9 10.55A5.6 5.6 0 0 1 5.45 4.1 4.9 4.9 0 1 0 11.9 10.55Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </Icon>
  );
}
