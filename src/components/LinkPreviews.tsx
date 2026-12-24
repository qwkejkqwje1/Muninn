import { ExternalLink } from "lucide-react"
import { linkLabel, useLinkPreview } from "../core/link-preview"

// Строка ссылки, как в Keep: картинка, заголовок страницы, домен.
// Без превью (выключено или страница молчит) — буква домена и путь.
function LinkRow({ href }: { href: string }) {
  const preview = useLinkPreview(href)
  const { host, path } = linkLabel(href)
  return (
    <a
      className="link-row"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={href}
      onClick={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()}
    >
      {preview?.image
        ? <img className="link-thumb" src={preview.image} alt="" />
        : <span className="link-thumb" aria-hidden="true">
            {host.charAt(0).toUpperCase()}
          </span>}
      <span className="link-text">
        <strong>{preview?.title ?? host}</strong>
        <small>{preview ? host : path || href}</small>
      </span>
      <ExternalLink size={14} />
    </a>
  )
}

export function LinkPreviews({ links }: { links: string[] }) {
  if (!links.length) return null
  return (
    <div className="link-rows">
      {links.map(href => <LinkRow key={href} href={href} />)}
    </div>
  )
}
