import { createGetUrl } from "fumadocs-core/source";

export const appName = "effect-gpui";
export const appDescription = "Native desktop apps with Effect UI and Effect Atom, drawn by GPUI.";
export const siteHost = "effect-gpui.utopy.sh";
export const siteUrl = `https://${siteHost}`;
export const docsRoute = "/docs";
export const docsImageRoute = "/og/docs";

export const gitConfig = {
  user: "utopyin",
  repo: "effect-gpui",
  branch: "main",
};

const getImageUrl = createGetUrl(docsImageRoute);

/** Bump when the OG image design changes so social caches refetch it. */
const imageVersion = 2;

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.webp"];

  return { segments, url: `${siteUrl}${getImageUrl(segments, page.locale)}?v=${imageVersion}` };
}
