import { useEffect, useState } from 'react'

export function CaptureImage({ blob, alt, className }: { blob: Blob; alt: string; className: string }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const src = URL.createObjectURL(blob)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [blob])
  return url ? <img src={url} alt={alt} className={className} /> : null
}
