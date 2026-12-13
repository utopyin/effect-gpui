// Monochrome masks. The shell tints each SVG with its surrounding text color.
export const icons = {
  home: '<path d="M3 10.5 12 3l9 7.5V19q0 2-2 2h-5v-7h-4v7H5q-2 0-2-2Z"/>',
  compose:
    '<path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6"/><path d="m19 2 3 3-10 10-4 1 1-4Z"/>',
  layers: '<path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
  star: '<path fill="black" stroke="none" d="m12 1 3.4 7 7.6 1-5.5 5.4 1.3 7.6-6.8-3.6L5.2 22l1.3-7.6L1 9l7.6-1Z"/>',
  unstar: '<path d="m12 2 3.1 6.4 7 1-5 4.9 1.2 7-6.3-3.4-6.3 3.4 1.2-7-5-4.9 7-1Z"/>',
  engineering:
    '<rect x="2.5" y="2.5" width="19" height="19" rx="3"/><circle fill="black" stroke="none" cx="12" cy="9" r="3.1"/><path fill="black" stroke="none" d="M5 18q0-5 7-5t7 5Z"/>',
  orbit:
    '<ellipse cx="12" cy="12" rx="11" ry="5" transform="rotate(-38 12 12)"/><circle cx="12" cy="12" r="8"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  open: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  closed: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  sort: '<path d="M4 6h11M4 11h8m-8 5h5m8-6v10m-3-3 3 3 3-3"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16M15 4v16"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  refresh: '<path d="M20 5v5h-5M4 19v-5h5M4 9a8.4 8.4 0 0 1 16 1M20 15a8.4 8.4 0 0 1-16-1"/>',
  keyboard:
    '<rect x="1.5" y="5" width="21" height="14" rx="3"/><path d="M6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8"/>',
  Backlog: '<circle cx="12" cy="12" r="9" stroke-dasharray="3.1 3.18" stroke-width="2.6"/>',
  Active:
    '<circle cx="12" cy="12" r="9" stroke-width="2.4"/><path fill="black" stroke="none" d="M12 5.5a6.5 6.5 0 0 1 0 13Z"/>',
  Done: '<path fill="black" fill-rule="evenodd" stroke="none" d="M12 1a11 11 0 1 1 0 22 11 11 0 0 1 0-22ZM5.5 12l5 5 8-9-1.6-1.5-6.5 7.3-3.3-3.4Z"/>',
  Low: '<path stroke-width="3" d="M5 18v-3M12 18v-.1M19 18v-.1"/>',
  Medium: '<path stroke-width="3" d="M5 18v-3M12 18v-8M19 18v-.1"/>',
  High: '<path stroke-width="3" d="M5 18v-3M12 18v-8M19 18V5"/>',
  Urgent:
    '<path fill="black" stroke="none" fill-rule="evenodd" d="M5 2h14q3 0 3 3v14q0 3-3 3H5q-3 0-3-3V5q0-3 3-3ZM11 6v8h2V6Zm0 10v2h2v-2Z"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
};
export type Icon = keyof typeof icons;
