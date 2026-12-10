import { Fragment } from 'react'
import { parseMarkdown, type Block, type Inline } from '@/lib/markdown'

/**
 * Показ заметки о выпуске.
 *
 * Разметка разобрана заранее (см. lib/markdown), здесь только вид: заголовки,
 * списки, код и ссылки выглядят как в остальной программе, а не как чужой
 * кусок страницы.
 *
 * Ссылка открывается через главный процесс, а не переходом окна: окно программы
 * не должно уходить на сайт, когда человек просто читает, что изменилось.
 */
export function MarkdownView({ text, className = '' }: { text: string; className?: string }) {
  const blocks = parseMarkdown(text ?? '')
  return <div className={`space-y-2 ${className}`}>{blocks.map(renderBlock)}</div>
}

function renderBlock(block: Block, index: number): JSX.Element {
  switch (block.kind) {
    case 'heading':
      return <Heading key={index} level={block.level} content={block.content} />
    case 'list':
      return block.ordered ? (
        <ol key={index} className="ml-4 list-decimal space-y-1">
          {block.items.map((item, at) => (
            <li key={at}>{renderInline(item)}</li>
          ))}
        </ol>
      ) : (
        <ul key={index} className="ml-4 list-disc space-y-1">
          {block.items.map((item, at) => (
            <li key={at}>{renderInline(item)}</li>
          ))}
        </ul>
      )
    case 'code':
      return (
        <pre
          key={index}
          className="overflow-x-auto rounded-md border bg-background/60 p-2 font-mono text-[11px] leading-relaxed"
        >
          {block.text}
        </pre>
      )
    case 'quote':
      return (
        <p key={index} className="border-l-2 border-border pl-2 text-muted-foreground">
          {renderInline(block.content)}
        </p>
      )
    case 'rule':
      return <hr key={index} className="border-border" />
    default:
      return <p key={index}>{renderInline(block.content)}</p>
  }
}

function Heading({ level, content }: { level: number; content: Inline[] }): JSX.Element {
  const size = level <= 1 ? 'text-sm font-semibold' : level === 2 ? 'text-[13px] font-semibold' : 'text-xs font-semibold'
  const text = renderInline(content)
  if (level <= 1) return <h3 className={size}>{text}</h3>
  if (level === 2) return <h4 className={size}>{text}</h4>
  return <h5 className={size}>{text}</h5>
}

function renderInline(content: Inline[]): JSX.Element[] {
  return content.map((piece, at) => {
    switch (piece.kind) {
      case 'bold':
        return (
          <strong key={at} className="font-semibold text-foreground">
            {piece.text}
          </strong>
        )
      case 'italic':
        return (
          <em key={at} className="italic">
            {piece.text}
          </em>
        )
      case 'code':
        return (
          <code key={at} className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
            {piece.text}
          </code>
        )
      case 'link':
        return (
          <a
            key={at}
            href={piece.href}
            className="cursor-pointer underline decoration-dotted underline-offset-2 hover:text-foreground"
            title={piece.href}
            onClick={(event) => {
              // В браузер, а не в это окно: щелчок по ссылке в заметке не
              // должен уводить программу со своего интерфейса.
              event.preventDefault()
              void window.hub.shell.openUrl(piece.href)
            }}
          >
            {piece.text}
          </a>
        )
      default:
        return <Fragment key={at}>{piece.text}</Fragment>
    }
  })
}
