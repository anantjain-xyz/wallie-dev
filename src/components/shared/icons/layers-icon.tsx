import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function LayersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M2.5 5.4 8 2.5l5.5 2.9L8 8.3 2.5 5.4Zm0 2.6L8 10.9 13.5 8m-11 2.6L8 13.5l5.5-2.9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </Icon>
  );
}
