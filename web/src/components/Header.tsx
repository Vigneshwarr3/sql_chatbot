import Link from 'next/link'

const NAV_LINKS = [
  { href: '/architecture', label: 'Architecture' },
  { href: '/demo', label: 'Demo' },
]

export default function Header() {
  return (
    <header
      className="sticky top-0 z-50 flex items-center justify-between px-6 h-16 backdrop-blur-sm"
      style={{ background: 'rgba(5,5,7,0.85)', borderBottom: '1px solid var(--border)' }}
    >
      <Link href="/" className="flex items-center select-none group">
        <span className="font-black tracking-tight text-xl leading-none uppercase">
          <span className="text-white">Chicago</span>{' '}
          <span className="text-red-600">Crime</span>
        </span>
      </Link>

      <nav className="flex items-center gap-6">
        {NAV_LINKS.map(link => (
          <Link
            key={link.href}
            href={link.href}
            className="text-sm font-medium text-gray-500 hover:text-gray-200 transition-colors tracking-wide"
          >
            {link.label}
          </Link>
        ))}
      </nav>
    </header>
  )
}
