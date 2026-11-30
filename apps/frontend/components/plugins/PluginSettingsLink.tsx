import Link from 'next/link'

/**
 * A link that opens one plug-in's settings dialog on the Plug-ins page (the page reads `?settings=<id>` and opens it).
 * Used wherever a message says "add its address in this plug-in's settings", so the words are a way there.
 */
export function PluginSettingsLink({ id, children = 'its settings' }: { id: string; children?: React.ReactNode }) {
  return (
    <Link href={`/plugins?settings=${encodeURIComponent(id)}`} style={{ color: 'var(--accent)', textDecoration: 'underline' }}>
      {children}
    </Link>
  )
}
