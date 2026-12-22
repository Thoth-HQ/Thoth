const paths = {
  home: 'M3.5 10.5 12 4l8.5 6.5V19a1 1 0 0 1-1 1H15v-5.5H9V20H4.5a1 1 0 0 1-1-1Z',
  practice: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-4a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-4.2a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6Z',
  library: 'M4.5 4h4v16h-4ZM10.5 4h4v16h-4ZM16.6 5.2l3.1-.8 2.8 14.9-3.1.8Z',
  me: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20.5a7.5 7.5 0 0 1 15 0',
  chevronRight: 'm9.5 6 6 6-6 6',
  quote: 'M5 6h14M5 11h14M5 16h9',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4',
  book: 'M22 10v6M2 10l10-5 10 5-10 5-10-5ZM6 12v5c3 2.5 9 2.5 12 0v-5',
  decks: 'M4 8h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM7 4h10M9 13h6',
  stats: 'M4 18V6m0 12h16M8 14l3-4 4 3 4-5',
  calendar: 'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM8 3v4m8-4v4M3 10h18m-12 5 2 2 4-4',
  back: 'M15 5 8 12l7 7',
  undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  star: 'm12 2 3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1Z',
  bulb: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9ZM10 21h4',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  sound: 'M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v16l-6-4-6 4V5a1 1 0 0 1 1-1Z',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z',
  note: 'M6 4h9l5 5v11a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm8 1v5h5M8 14h8M8 18h5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm10 3-4.35-4.35',
  refresh: 'M20 11a8 8 0 0 0-14.5-4.5M4 4v5h5M4 13a8 8 0 0 0 14.5 4.5M20 20v-5h-5',
  pen: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  verb: 'M4 7h11a4 4 0 0 1 0 8H9m0 0 3-3m-3 3 3 3',
  headphones: 'M4 18v-5a8 8 0 0 1 16 0v5M4 15h2a2 2 0 0 1 2 2v1a2 2 0 0 1-2 2H4Zm16 0h-2a2 2 0 0 0-2 2v1a2 2 0 0 0 2 2h2Z',
  play: 'M7 5l12 7-12 7Z',
  pause: 'M7 5h3v14H7Zm7 0h3v14h-3Z',
  prev: 'M6 5v14M18 6l-9 6 9 6Z',
  next: 'M18 5v14M6 6l9 6-9 6Z',
  repeat: 'M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
  download: 'M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2',
  camera: 'M4 8h3l2-2h6l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM15 14a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  photo: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2ZM10.5 9.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0ZM20 16l-5-5-6 6',
  check: 'm5 12 5 5 9-10',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3',
}

export type IconName = keyof typeof paths

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
