import { iconClassName, type IconProps } from "@/components/shared/icons/icon";

/**
 * An image with a plus: "add an image". The bot composer uses this rather than
 * `ImageIcon`, which the create-session dialog uses; sharing that module made
 * the shell's lazy dialog load one more chunk on every workspace route.
 */
export function ImagePlusIcon({ className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      className={iconClassName(className)}
      fill="none"
      viewBox="0 0 16 16"
      {...props}
    >
      <path
        d="M9 3H3.5A1.5 1.5 0 0 0 2 4.5v7A1.5 1.5 0 0 0 3.5 13h9a1.5 1.5 0 0 0 1.5-1.5V8"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
      <path
        d="m2.5 11.25 3-2.75 2.5 2 2-1.75 3.5 3M12 1.75v4M10 3.75h4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.2"
      />
      <circle cx="5.75" cy="6.25" r="1" fill="currentColor" />
    </svg>
  );
}
