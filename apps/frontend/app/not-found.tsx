// An address that does not exist (a mistyped link, or a plug-in that has since been removed): a plain sentence inside
// the app's frame, in place of Next's default white box.
import Link from 'next/link'

export default function NotFound() {
  return (
    <div role="alert" style={{
      maxWidth: 520, margin: '15vh auto', padding: '22px 24px', borderRadius: 12,
      border: '1px solid var(--border-strong)', borderLeftWidth: 3, borderLeftColor: 'var(--accent)',
      background: 'var(--surface)', color: 'var(--text)',
    }}>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>That page does not exist. The link may be mistyped, or the page may have been removed.</p>
      <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>Press / on a computer, or tap the magnifier, to search for a page.</p>
      <Link href="/" style={{
        display: 'inline-flex', alignItems: 'center', marginTop: 14, height: 36, padding: '0 16px', borderRadius: 8, textDecoration: 'none',
        border: '1px solid var(--accent)', color: 'var(--accent)',
        fontFamily: 'var(--font-mono)', fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase',
      }}>Go to the dashboard</Link>
    </div>
  )
}
