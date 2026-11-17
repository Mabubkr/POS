/** أيقونات خطية موحّدة (بدل الرموز التعبيرية) */
const PATHS: Record<string, string> = {
  reports: 'M3 3v18h18 M7 15l4-4 3 3 5-6',
  lock: 'M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4',
  products: 'M4 11h16 M5 11a7 7 0 0 1 14 0 M4 15h16 M5 15v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2',
  categories: 'M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z',
  modifiers: 'M12 8v8 M8 12h8 M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z',
  channels: 'M2 7h12v9H2z M14 10h4l3 3v3h-7 M6 20a2 2 0 1 0 0-4a2 2 0 0 0 0 4z M17 20a2 2 0 1 0 0-4a2 2 0 0 0 0 4z',
  recipes: 'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z M5 18a2 2 0 0 1 2-2h12 M9 8h6 M9 11h4',
  box: 'M3 7l9-4 9 4-9 4z M3 7v10l9 4 9-4V7 M12 11v10',
  cart: 'M3 4h2l2.4 11h10.8L21 7H6.1 M9 20a1 1 0 1 0 0-2a1 1 0 0 0 0 2z M18 20a1 1 0 1 0 0-2a1 1 0 0 0 0 2z',
  supplier: 'M3 21h18 M5 21V9l7-5 7 5v12 M9 21v-6h6v6',
  moves: 'M7 4v15 M3 15l4 4 4-4 M17 20V5 M13 9l4-4 4 4',
  factory: 'M3 21V10l5 3V10l5 3V10l5 3V4h3v17z M7 17h2 M12 17h2 M17 17h2',
  pie: 'M12 3v9h9 M21 12a9 9 0 1 1-9-9',
  store: 'M3 9l1.5-5h15L21 9z M3 9a3 3 0 0 0 6 0a3 3 0 0 0 6 0a3 3 0 0 0 6 0 M5 12v9h14v-9 M10 21v-5h4v5',
  users: 'M9 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M2 21a7 7 0 0 1 14 0 M16 3.5a4 4 0 0 1 0 7.5 M22 21a7 7 0 0 0-4-6.3',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6 M9 16h3',
  import: 'M12 3v12 M7 10l5 5 5-5 M4 17v4h16v-4',
  settings: 'M4 6h9 M17 6h3 M4 12h3 M11 12h9 M4 18h11 M19 18h1 M15 4v4 M9 10v4 M17 16v4',
  logout: 'M14 4h5v16h-5 M10 8l-4 4 4 4 M6 12h10',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  download: 'M12 4v11 M7 10l5 5 5-5 M5 20h14',
  chevron: 'M6 9l6 6 6-6',
  collapse: 'M4 4h16v16H4z M15 4v16 M10 9l-3 3 3 3',
  expand: 'M4 4h16v16H4z M15 4v16 M7 9l3 3-3 3',
  sun: 'M12 16a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  auto: 'M12 3a9 9 0 1 0 0 18z M12 3a9 9 0 0 1 0 18',
  up: 'M12 19V5 M6 11l6-6 6 6',
  help: 'M12 21a9 9 0 1 0 0-18a9 9 0 0 0 0 18z M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14 M12 17.5v.01',
  support: 'M4 13v-1a8 8 0 0 1 16 0v1 M4 13h3v6H5a1 1 0 0 1-1-1z M20 13h-3v6h2a1 1 0 0 0 1-1z M17 19a3 3 0 0 1-3 2h-2',
  user: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9c-4.5-1-8-4-8-9V6z M9 12l2 2 4-4',
  pulse: 'M3 12h4l3-7 4 14 3-7h4',
  gauge: 'M4 16a8 8 0 1 1 16 0 M12 16l4-5 M3 20h18',
  team: 'M9 11a4 4 0 1 0 0-8a4 4 0 0 0 0 8z M2 21a7 7 0 0 1 14 0 M16 3.5a4 4 0 0 1 0 7.5 M22 21a7 7 0 0 0-4-6.3',
  bug: 'M8 9h8v7a4 4 0 0 1-8 0z M9 9V7a3 3 0 0 1 6 0v2 M4 12h4 M16 12h4 M5 7l3 2 M19 7l-3 2 M5 19l3-2 M19 19l-3-2',
  tag: 'M3 12V4h8l10 10-8 8z M7.5 8.5v.01',
  spark: 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  mail: 'M3 6h18v12H3z M3 7l9 6 9-6',
  search: 'M11 18a7 7 0 1 0 0-14a7 7 0 0 0 0 14z M21 21l-5-5',
  down: 'M12 5v14 M6 13l6 6 6-6',
};

export default function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden className="icon">
      <path d={PATHS[name] ?? PATHS.box} />
    </svg>
  );
}
