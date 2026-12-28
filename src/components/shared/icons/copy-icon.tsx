import { Icon, type IconProps } from "@/components/shared/icons/icon";

export function CopyIcon(props: IconProps) {
  return (
    <Icon
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M2.5 10V4A1.5 1.5 0 0 1 4 2.5h6" />
    </Icon>
  );
}
