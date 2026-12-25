/**
 * Inline SVG icon set for the HUD. Every icon is drawn from primitives, so
 * nothing depends on system emoji fonts (which render some glyphs as
 * empty boxes). Unknown names fall back to a generic diamond.
 */
const PATHS: Record<string, string> = {
  coin: `<circle cx="12" cy="12" r="8" fill="#e8b64c" stroke="#a87c1e" stroke-width="1.6"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="#a87c1e" stroke-width="1.4"/>`,
  gem: `<polygon points="12,3 20,10 12,21 4,10" fill="#b46ae8" stroke="#7b2bd6" stroke-width="1.4"/><polygon points="12,3 16,10 12,21 8,10" fill="#d3a6ff" opacity="0.7"/>`,
  heart: `<path d="M12 20.5C6 16.5 3 13.3 3 9.6 3 6.9 5 5 7.6 5c1.7 0 3.4.9 4.4 2.3C13 5.9 14.7 5 16.4 5 19 5 21 6.9 21 9.6c0 3.7-3 6.9-9 10.9z" fill="#e05c4d"/>`,
  mana: `<path d="M12 3c3.2 4.2 6 7.6 6 11a6 6 0 1 1-12 0c0-3.4 2.8-6.8 6-11z" fill="#58a6d6"/>`,
  energy: `<polygon points="13,2 4,14 11,14 9,22 20,9 12.5,9" fill="#ffd166" stroke="#c98a2d" stroke-width="1.2"/>`,
  bolt: `<polygon points="13,2 4,14 11,14 9,22 20,9 12.5,9" fill="#6ad9ff" stroke="#2d7fb8" stroke-width="1.2"/>`,
  boot: `<path d="M6 3h5v7.5l7 3.2c1.6.7 2 2 2 3.3H6z" fill="#7fb069" stroke="#4d7a38" stroke-width="1.2"/>`,
  sword: `<g stroke-linecap="round"><path d="M5 19L15.5 8.5" stroke="#8a653c" stroke-width="2.4"/><path d="M14 4l6-1-1 6-8.5 8.5a2 2 0 0 1-3-3z" fill="#d7dde6" stroke="#8e99a8" stroke-width="1.2"/><path d="M7 15l2 2M4 18l2 2" stroke="#c4a25c" stroke-width="2.2"/></g>`,
  dagger: `<g stroke-linecap="round"><path d="M6 18L13 11" stroke="#5d4630" stroke-width="2.2"/><path d="M13 5l6-2-2 6-6.5 6.5a1.8 1.8 0 0 1-2.8-2.8z" fill="#d7dde6" stroke="#8e99a8" stroke-width="1.1"/><path d="M9 15l2 2" stroke="#c4a25c" stroke-width="2"/></g>`,
  staff: `<g stroke-linecap="round"><path d="M7 21L14 8" stroke="#6e4a2c" stroke-width="2.4"/><circle cx="16" cy="6" r="3.4" fill="#7fd8ff" stroke="#2d7fb8" stroke-width="1.2"/><circle cx="16" cy="6" r="1" fill="#e6f7ff"/></g>`,
  bow: `<g stroke-linecap="round" fill="none"><path d="M7 3c4 5 4 13 0 18" stroke="#8a653c" stroke-width="2.2"/><path d="M7 3v18" stroke="#d8cba4" stroke-width="1.2"/><path d="M7 12h11M15 9l3 3-3 3" stroke="#c4a25c" stroke-width="1.8"/></g>`,
  shield: `<path d="M12 3l7 2.5V11c0 4.8-3 8.2-7 10-4-1.8-7-5.2-7-10V5.5z" fill="#8fd3ff" stroke="#2b6ea6" stroke-width="1.6"/><circle cx="12" cy="11" r="2.2" fill="#e6f7ff"/>`,
  fire: `<path d="M12 2.5c1 3.2 5 5.6 5 10a5 5 0 1 1-10 0c0-2.4 1.2-4 2.4-5.6.3 1.4 1 2.3 2 2.9-.4-2.7.1-5.2.6-7.3z" fill="#f4842a" stroke="#c2540e" stroke-width="1.1"/>`,
  ice: `<g stroke="#5cc8e6" stroke-width="2" stroke-linecap="round"><path d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9"/></g>`,
  fel: `<path d="M12 4c4 1 7 4.4 7 9a7 7 0 1 1-14 0c0-4.6 3-8 7-9z" fill="#a04de0" stroke="#7b2bd6" stroke-width="1.4"/><circle cx="9.5" cy="12" r="1.4" fill="#7de08a"/><circle cx="14.5" cy="12" r="1.4" fill="#7de08a"/>`,
  heal: `<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" fill="#58cc7a" stroke="#2d7a38" stroke-width="1.2"/>`,
  stun: `<polygon points="12,2.5 14.8,8.8 21.5,9.6 16.4,14.2 17.8,20.8 12,17.2 6.2,20.8 7.6,14.2 2.5,9.6 9.2,8.8" fill="#ffd93c" stroke="#c98a2d" stroke-width="1.2"/>`,
  burn: `<path d="M12 5c.8 2.6 4 4.5 4 8a4 4 0 1 1-8 0c0-1.9 1-3.2 1.9-4.5.2 1.1.8 1.9 1.6 2.3-.3-2.2 0-4.2.5-5.8z" fill="#f4842a"/>`,
  regen: `<path d="M5 19C5 10 10 4.5 20 4c-.5 10-6 15-15 15zm0 0c3-6 7-9 11-11" fill="#7fe08a" stroke="#2d7a38" stroke-width="1.2"/>`,
  target: `<circle cx="12" cy="12" r="8.5" fill="none" stroke="#e05c4d" stroke-width="2"/><circle cx="12" cy="12" r="4.5" fill="none" stroke="#e05c4d" stroke-width="2"/><circle cx="12" cy="12" r="1.6" fill="#e05c4d"/>`,
  clock: `<circle cx="12" cy="12" r="8.5" fill="none" stroke="#c4a25c" stroke-width="2"/><path d="M12 7v5l3.5 2" stroke="#c4a25c" stroke-width="2" stroke-linecap="round" fill="none"/>`,
  gear: `<g fill="#c4a25c"><rect x="10.6" y="2.5" width="2.8" height="5.5" rx="1.2"/><rect x="10.6" y="2.5" width="2.8" height="5.5" rx="1.2" transform="rotate(60 12 12)"/><rect x="10.6" y="2.5" width="2.8" height="5.5" rx="1.2" transform="rotate(120 12 12)"/><circle cx="12" cy="12" r="5.2"/><circle cx="12" cy="12" r="2.2" fill="#241d2c"/></g>`,
  soundOn: `<g stroke-linecap="round"><path d="M4 10v4h4l5 4V6l-5 4z" fill="#eadfc4"/><path d="M16 9c1.2 1.6 1.2 4.4 0 6M18.5 6.5c2.4 3 2.4 8 0 11" stroke="#58cc7a" stroke-width="2" fill="none"/></g>`,
  soundOff: `<g stroke-linecap="round"><path d="M4 10v4h4l5 4V6l-5 4z" fill="#eadfc4"/><path d="M16 9l6 6M22 9l-6 6" stroke="#e05c4d" stroke-width="2"/></g>`,
  check: `<path d="M4 12.5l5.5 5.5L20 6.5" stroke="#9ccf5e" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  star: `<polygon points="12,2.5 14.8,8.8 21.5,9.6 16.4,14.2 17.8,20.8 12,17.2 6.2,20.8 7.6,14.2 2.5,9.6 9.2,8.8" fill="#ffd166"/>`,
  skull: `<g fill="#e8e2d2"><circle cx="12" cy="10" r="6.5"/><rect x="8" y="14" width="8" height="5" rx="1.5"/></g><circle cx="9.3" cy="10.5" r="1.8" fill="#241d2c"/><circle cx="14.7" cy="10.5" r="1.8" fill="#241d2c"/>`,
  chest: `<g><rect x="3.5" y="10" width="17" height="9" rx="1.5" fill="#8a653c" stroke="#5d3d1e" stroke-width="1.4"/><path d="M3.5 10a8.5 5.5 0 0 1 17 0z" fill="#a87c4c" stroke="#5d3d1e" stroke-width="1.4"/><rect x="10.4" y="10" width="3.2" height="5" fill="#c4a25c"/></g>`,
  home: `<path d="M4 11l8-7 8 7v9h-5.5v-6h-5v6H4z" fill="#c4a25c"/>`,
  scroll: `<g><rect x="6" y="4" width="12" height="16" rx="2" fill="#e8dcc0" stroke="#8a653c" stroke-width="1.4"/><path d="M9 9h6M9 12.5h6M9 16h4" stroke="#8a653c" stroke-width="1.6" stroke-linecap="round"/></g>`,
  potion: `<g><path d="M10 3h4v4l2.5 3.5a6 6 0 1 1-9 0L10 7z" fill="#e05c7a" stroke="#a83a54" stroke-width="1.4"/><rect x="9.6" y="2" width="4.8" height="2.4" rx="1" fill="#8a653c"/></g>`,
  horn: `<g stroke-linecap="round"><path d="M4 10v4h4l10 5V5L8 10z" fill="#58a6d6"/><path d="M20 9c1.4 1.8 1.4 4.2 0 6" stroke="#58a6d6" stroke-width="1.8" fill="none"/></g>`,
  diamond: `<polygon points="12,3 21,12 12,21 3,12" fill="none" stroke="#c4a25c" stroke-width="2"/>`,
};

export function icon(name: string, size = 16): string {
  const inner = PATHS[name] ?? PATHS["diamond"] ?? "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" style="vertical-align:-0.2em;flex:0 0 auto">${inner}</svg>`;
}
