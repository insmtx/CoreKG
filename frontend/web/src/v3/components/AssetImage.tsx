import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { fetchBlob } from '@/api/v3/client'

export interface AssetImageProps {
  src: string
  alt: string
  style?: CSSProperties
}

/** Loads an authenticated asset URL as a Blob URL for <img> rendering. */
export function AssetImage({ src, alt, style }: AssetImageProps): ReactNode {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    let created: string | null = null
    setObjectUrl(null)
    setFailed(false)
    void fetchBlob(src)
      .then((blob) => {
        if (cancelled) return
        created = URL.createObjectURL(blob)
        setObjectUrl(created)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      if (created !== null) URL.revokeObjectURL(created)
    }
  }, [src])

  if (failed) return null
  if (objectUrl === null) {
    return (
      <div
        aria-label={alt}
        style={{
          width: 220,
          height: 120,
          borderRadius: 6,
          background: 'var(--color-bg-page)',
          border: '1px solid var(--color-border)',
          ...style,
        }}
      />
    )
  }
  return <img src={objectUrl} alt={alt} style={style} />
}
