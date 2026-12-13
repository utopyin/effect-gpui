import { createGetUrl } from "fumadocs-core/source";

export const appName = "effect-gpui";
export const appDescription = "A native GPUI Shell renderer for Effect UI and Effect Atom.";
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

export function getPageImageUrl(page: { slugs: string[]; locale?: string }) {
  const segments = [...page.slugs, "image.webp"];

  return { segments, url: `${siteUrl}${getImageUrl(segments, page.locale)}` };
}
