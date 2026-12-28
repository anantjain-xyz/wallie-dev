import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function FactoryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path
        d="M2.5 13V6.5L6 8V5l3.5 2 1-4h2l1 10zM5 10h.1m2.9 0h.1m2.9 0h.1"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
    </Icon>
  );
}
