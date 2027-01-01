const svg = (body: string): string =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

export const ICONS = {
  newFile: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M12 12v6M9 15h6"/>'),
  open: svg('<path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/>'),
  save: svg('<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v6h8V4"/><path d="M8 20v-6h8v6"/>'),
  undo: svg('<path d="M9 8H5V4"/><path d="M5 8a8 8 0 1 1-1 7"/>'),
  redo: svg('<path d="M15 8h4V4"/><path d="M19 8a8 8 0 1 0 1 7"/>'),
  sketch: svg('<path d="M4 20 16 8l4 4L8 24H4z"/><path d="M14 6l4 4"/>'),
  select: svg('<path d="M5 3v16l4.2-4.2L12 21l2.2-1-2.8-6.2H18z"/>'),
  line: svg('<path d="M5 19 19 5"/><circle cx="5" cy="19" r="1.6" fill="currentColor"/><circle cx="19" cy="5" r="1.6" fill="currentColor"/>'),
  rectangle: svg('<rect x="4" y="6" width="16" height="12" rx="1"/>'),
  circle: svg('<circle cx="12" cy="12" r="7"/>'),
  dimension: svg('<path d="M4 12h16"/><path d="M4 8v8M20 8v8"/><path d="M8 10v4M16 10v4"/>'),
  extrude: svg('<path d="M7 14 12 17l5-3-5-3z"/><path d="M7 14V8l5-3 5 3v6"/><path d="M12 5v6"/>'),
  revolve: svg('<ellipse cx="12" cy="12" rx="7" ry="3"/><path d="M12 5v14"/><path d="M16 7.5c2 1 3 2.4 3 4.5"/>'),
  box: svg('<path d="M4 8 12 4l8 4-8 4z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>'),
  cylinder: svg('<ellipse cx="12" cy="6" rx="6" ry="2.4"/><path d="M6 6v12c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4V6"/>'),
  sphere: svg('<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="8" ry="3.2"/><path d="M12 4c2.4 2.2 3.6 5 3.6 8s-1.2 5.8-3.6 8"/>'),
  import: svg('<path d="M12 4v10"/><path d="M8 10l4 4 4-4"/><path d="M5 18h14"/>'),
  export: svg('<path d="M12 14V4"/><path d="M8 8l4-4 4 4"/><path d="M5 18h14"/>'),
  delete: svg('<path d="M5 7h14"/><path d="M9 7V5h6v2"/><path d="M8 7l1 13h6l1-13"/>'),
  finish: svg('<path d="M5 12.5 10 17l9-10"/>'),
  cancel: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  origin: svg('<circle cx="12" cy="12" r="2"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>'),
  plane: svg('<path d="M4 15h16l-3-6H7z"/><path d="M7 9 9 6h8l3 3"/>'),
  body: svg('<path d="M5 8 12 4l7 4v8l-7 4-7-4z"/>'),
  mesh: svg('<path d="M4 7h16v10H4z"/><path d="M4 12h16M12 7v10"/>'),
  chevron: svg('<path d="M8 10l4 4 4-4"/>'),
} as const;

export type IconName = keyof typeof ICONS;
