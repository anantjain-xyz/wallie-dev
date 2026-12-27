"use client";

import Image from "next/image";
import { useCallback, useState } from "react";

import { buildImageOptimizerConfig } from "@/lib/storage/image-optimizer-config";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";
import { cn } from "@/lib/utils";

const uploadPath = "/storage/v1/object/public/profile-avatars/";

/**
 * Whether the URL is a photo uploaded to this installation: `<user id>/<object id>.<extension>` in
 * the public bucket. Only these may go to the image optimizer, and `next dev` throws on any other
 * remote URL. Some valid Supabase URLs, such as an IPv6 address, get no optimizer allowlist at all.
 */
function isUploadedPhoto(url: string, supabaseUrl: string) {
  if (!buildImageOptimizerConfig(supabaseUrl).remotePatterns?.length) return false;
  const prefix = new URL(uploadPath, supabaseUrl).href;
  return url.startsWith(prefix) && /^[\w-]+\/[\w-]+\.\w+$/.test(url.slice(prefix.length));
}

/**
 * The optimizer scales by width, but `object-cover` fills the circle by the shorter side. This keeps
 * photos up to 16:9 as tall as the circle; a photo wider than that is scaled up slightly.
 */
function widthToRequest(size: number) {
  return Math.ceil((size * 16) / 9);
}

function ProfileAvatarContent({
  initial,
  size,
  url,
}: {
  initial: string;
  size: number;
  url: string | null;
}) {
  const config = useSupabasePublicConfig();
  const [failures, setFailures] = useState(0);
  // next/image reloads the image whenever this callback changes.
  const handleError = useCallback(() => setFailures((count) => count + 1), []);

  if (!url) return initial;

  const canResize = config !== null && isUploadedPhoto(url, config.url);

  if (canResize && failures === 0) {
    const width = widthToRequest(size);
    return (
      <Image
        alt=""
        className="h-full w-full object-cover"
        height={width}
        onError={handleError}
        src={url}
        width={width}
      />
    );
  }

  // The original also covers an optimizer that refuses the image, such as one over its quota.
  if (failures > (canResize ? 1 : 0)) return initial;

  return (
    // Provider metadata can contain remote hosts that are not known at build time.
    // eslint-disable-next-line @next/next/no-img-element
    <img alt="" className="h-full w-full object-cover" onError={handleError} src={url} />
  );
}

export function ProfileAvatar({
  className,
  name,
  size = 36,
  url,
}: {
  className?: string;
  name: string;
  /**
   * The largest size it is drawn at, in pixels. Everything up to the default shares one pair of
   * resized files (1x and 2x), because each distinct size is a billed transformation on Vercel.
   */
  size?: number;
  url: string | null;
}) {
  const initial = name.trim().charAt(0).toUpperCase() || "?";

  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-control-hover font-semibold text-foreground",
        className,
      )}
    >
      <ProfileAvatarContent key={url ?? "initials"} initial={initial} size={size} url={url} />
    </span>
  );
}
