export function Backdrop({ variant }: { variant: 'sharp' | 'soft' }) {
  const soft = variant === 'soft'
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <img alt="" src="/wallpapers/dutch-dawn.png" className="size-full object-cover"
        style={soft ? { filter: 'blur(36px) saturate(1.14)', transform: 'scale(1.18)' } : undefined} />
      {soft && <div className="absolute inset-0 bg-[var(--surface-veil)]" />}
    </div>
  )
}
