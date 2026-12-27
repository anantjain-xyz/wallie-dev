// @vitest-environment jsdom

import { fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { hasRemoteMatch } from "next/dist/shared/lib/match-remote-pattern";
import { describe, expect, it } from "vitest";

import { buildImageOptimizerConfig } from "@/lib/storage/image-optimizer-config";
import { SupabasePublicConfigProvider } from "@/lib/supabase/public-config-provider";

import { ProfileAvatar } from "./profile-avatar";

const origin = "https://wallie-project.supabase.co";
const bucketUrl = `${origin}/storage/v1/object/public/profile-avatars`;
const uploadedUrl = `${bucketUrl}/00000000-0000-4000-8000-000000000001/photo.jpg`;

function renderAvatar(url: string | null, { size, supabaseUrl = origin }: AvatarOptions = {}) {
  return render(
    <SupabasePublicConfigProvider value={{ publishableKey: "key", url: supabaseUrl }}>
      <ProfileAvatar name="Ada Lovelace" size={size} url={url} />
    </SupabasePublicConfigProvider>,
  );
}

type AvatarOptions = { size?: number; supabaseUrl?: string };

/** The widths the browser may ask the optimizer for; empty when it loads the original. */
function requestedWidths(container: HTMLElement) {
  const image = container.querySelector("img")!;
  const candidates = [image.src, ...image.srcset.split(", ").map((entry) => entry.split(" ")[0])];
  return [
    ...new Set(
      candidates
        .filter((candidate) => candidate.includes("/_next/image?"))
        .map((candidate) => Number(new URL(candidate, "http://app.test").searchParams.get("w"))),
    ),
  ].sort((a, b) => a - b);
}

describe("ProfileAvatar", () => {
  it("asks for one small pair of files for an uploaded photo, never the original", () => {
    const { container } = renderAvatar(uploadedUrl);
    const image = container.querySelector("img")!;

    expect(requestedWidths(container)).toEqual([64, 128]);
    expect(image.src).not.toBe(uploadedUrl);
    expect(image.srcset).not.toContain(`${uploadedUrl} `);
  });

  it("asks for larger files only where the photo is drawn larger", () => {
    const { container } = renderAvatar(uploadedUrl, { size: 64 });

    expect(requestedWidths(container)).toEqual([128, 256]);
  });

  it.each([undefined, 64])(
    "asks for enough width to fill the circle with a 16:9 photo (size %s)",
    (size) => {
      const { container } = renderAvatar(uploadedUrl, { size });
      const heights = requestedWidths(container).map((width) => (width * 9) / 16);

      // 36 px is the largest circle that uses the default size.
      expect(heights[0]).toBeGreaterThanOrEqual(size ?? 36);
      expect(heights[1]).toBeGreaterThanOrEqual((size ?? 36) * 2);
    },
  );

  it.each([
    "https://lh3.googleusercontent.com/a/photo=s96-c",
    "blob:https://wallie.dev/7d0a1f8c",
    "https://other-project.supabase.co/storage/v1/object/public/profile-avatars/user/photo.jpg",
    `${origin}/storage/v1/object/public/session-attachments/user/photo.jpg`,
    `${bucketUrl}/user/photo.jpg?download=1`,
    `${bucketUrl}/../session-attachments/photo.jpg`,
  ])("loads anything that is not an uploaded photo from its own URL: %s", (url) => {
    const { container } = renderAvatar(url);

    expect(container.querySelector("img")).toHaveAttribute("src", url);
    expect(container.querySelector("img")).not.toHaveAttribute("srcset");
  });

  it.each([
    origin,
    `${origin}/`,
    "https://storage.example.com:8443",
    "http://127.0.0.1:54321",
    "http://[::1]:54321",
    `${origin}/base`,
  ])("only sends the optimizer what its allowlist accepts for %s", (supabaseUrl) => {
    // Built the way storage-js builds a public URL.
    const url = `${supabaseUrl.replace(/\/$/, "")}/storage/v1/object/public/profile-avatars/user/photo.jpg`;
    const { remotePatterns = [] } = buildImageOptimizerConfig(supabaseUrl);
    const { container } = renderAvatar(url, { supabaseUrl });

    expect(requestedWidths(container).length > 0).toBe(
      hasRemoteMatch([], remotePatterns, new URL(url)),
    );
  });

  it("falls back to the original and then to initials when an uploaded photo fails", () => {
    const { container } = renderAvatar(uploadedUrl);

    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toHaveAttribute("src", uploadedUrl);
    expect(requestedWidths(container)).toEqual([]);

    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("A");
  });

  it("falls back to initials when the current image URL fails", () => {
    const { container, rerender } = render(
      <ProfileAvatar name="Ada Lovelace" url="https://provider.example/broken.png" />,
    );

    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    fireEvent.error(image!);

    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("A");

    rerender(<ProfileAvatar name="Ada Lovelace" url="https://provider.example/refreshed.png" />);
    expect(container.querySelector("img")).toHaveAttribute(
      "src",
      "https://provider.example/refreshed.png",
    );
  });
});
