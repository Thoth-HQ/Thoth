const paths = {
  quill: 'M3 21 16 8M7 17C4 10 12 4 21 3c0 3-1 6-3 8l-4 1 2 1c-2 3-5 5-9 4Z',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  decks: 'M3 4h4v16H3zM7 5h4v15H7zM13 5l4-1 4 15-4 1z',
  stats: 'M4 20v-6h4v6zM10 20V4h4v16zM16 20V9h4v11z',
  calendar: 'M6 5h12q3 0 3 3v10q0 3-3 3H6q-3 0-3-3V8q0-3 3-3ZM8 3v4m8-4v4M3 10h18m-12 5 2 2 4-4',
  back: 'M15 5 8 12l7 7',
  undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  star: 'm12 2 3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1Z',
  bulb: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9ZM10 21h4',
  close: 'M6 6l12 12M18 6 6 18',
  sound: 'M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12',
}

export function Icon({ name, size = 24 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
