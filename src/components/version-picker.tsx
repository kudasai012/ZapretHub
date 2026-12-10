import { useEffect, useState } from 'react'
import { Download, History, Loader2, Search } from 'lucide-react'
import type { ComponentKey, ComponentRelease, Lang } from '@shared/contract'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'

/** Кнопка выбора версии: одна и та же в карточке компонента и в настройках. */
export function VersionPickButton({
  lang,
  onClick,
  title
}: {
  lang: Lang
  onClick: () => void
  title?: string
}) {
  const t = useT(lang)
  return (
    <Button
      size="sm"
      variant="outline"
      className="h-7 gap-1.5 text-xs"
      title={title ?? t('upd.pick_version')}
      onClick={onClick}
    >
      <History className="h-3 w-3" />
      {t('upd.pick_version')}
    </Button>
  )
}

/** Сколько версий приносит одна страница GitHub. */
const PAGE_SIZE = 20

/**
 * Диалог выбора версии компонента.
 *
 * Зачем он: обновление всегда тянет ПОСЛЕДНИЙ релиз, а бывает нужен другой —
 * откат с релиза, на котором обход сломался, или переход на мажорную версию
 * раньше, чем её отметили последней. Первый экран — последние 20 релизов;
 * «Ещё» подгружает следующие, а поиск находит точную версию по тегу, даже
 * если её нет ни на одной загруженной странице.
 *
 * Установка идёт тем же путём, что и обновление: остановка компонента,
 * загрузка, подмена, возврат списков адресов на место.
 */
export function VersionPicker({
  open,
  onOpenChange,
  componentKey,
  name,
  current,
  lang,
  onInstalled
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  componentKey: ComponentKey
  /** Имя компонента для заголовка: «zapret-discord-youtube». */
  name: string
  /** Что стоит сейчас — эту строку помечаем в списке. */
  current: string
  lang: Lang
  onInstalled: () => void
}) {
  const t = useT(lang)
  const [versions, setVersions] = useState<ComponentRelease[] | null>(null)
  const [page, setPage] = useState(1)
  /** false — GitHub вернул меньше страницы: дальше релизов нет, «Ещё» прячем. */
  const [hasMore, setHasMore] = useState(false)
  const [moreBusy, setMoreBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [searchBusy, setSearchBusy] = useState(false)
  const [searchMiss, setSearchMiss] = useState(false)
  /** Теги, подходящие под последний поиск: их строки подсвечиваются. */
  const [hits, setHits] = useState<string[]>([])
  /**
   * Теги, которые прошлый поиск приколол к верху списка (их нет на
   * загруженных страницах). Новый поиск их убирает: иначе сверху копится
   * стружка старых запросов, и в ней теряется актуальный ответ.
   */
  const [pinned, setPinned] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  // Открыли — спрашиваем GitHub заново: список версий должен быть свежим,
  // а не тем, что программа запомнила при прошлой проверке.
  useEffect(() => {
    if (!open) return
    setVersions(null)
    setPage(1)
    setHasMore(false)
    setQuery('')
    setSearchMiss(false)
    setHits([])
    setPinned([])
    let alive = true
    window.hub.updates
      .versions(componentKey, 1)
      .then((list) => {
        if (!alive) return
        // Строку от прямого запроса (найти можно и то, чего нет на первой
        // странице) не затираем: «Найти» могло успеть ответить раньше
        // догрузившегося списка.
        setVersions((prev) => {
          const extra = (prev ?? []).filter((item) => !list.some((fresh) => fresh.tag === item.tag))
          return [...extra, ...list]
        })
        setHasMore(list.length >= PAGE_SIZE)
      })
      .catch(() => {
        if (alive) setVersions([])
      })
    return () => {
      alive = false
    }
  }, [open, componentKey])

  /** Догружает следующую страницу релизов в конец списка. */
  const loadMore = async (): Promise<void> => {
    const next = page + 1
    setMoreBusy(true)
    try {
      const list = await window.hub.updates.versions(componentKey, next)
      setPage(next)
      setHasMore(list.length >= PAGE_SIZE)
      setVersions((prev) => {
        const seen = new Set((prev ?? []).map((item) => item.tag))
        return [...(prev ?? []), ...list.filter((item) => !seen.has(item.tag))]
      })
    } catch {
      /* список не вырос — кнопка останется, человек может попробовать снова */
    } finally {
      setMoreBusy(false)
    }
  }

  /**
   * Поиск по тегу. Сначала смотрим уже загруженные страницы: ВСЕ подходящие
   * версии подсвечиваются (запрос «1.4» находит и 1.4.0, и 1.4.1, и 1.4.7),
   * а список прокручивается к первой из них — к самому верху найденного.
   * Если локально никого нет, спрашиваем GitHub напрямую: релиз может быть
   * старше любой загруженной страницы, и листать до него не нужно.
   */
  const search = async (): Promise<void> => {
    // «v» срезаем в любом регистре (теги пишут и «V1.4»), хвостовые точки
    // и пробелы тоже: «1.4.» — это всё ещё «серия 1.4», а не другой запрос.
    const wanted = query.trim().replace(/^v/i, '').replace(/[.\s]+$/, '')
    if (!wanted || searchBusy) return
    setSearchBusy(true)
    setSearchMiss(false)
    // Прошлый поиск приколол свои находки к верху списка — новый поиск их
    // убирает, чтобы стружка старых запросов не висела над актуальным ответом.
    if (pinned.length > 0) {
      const old = new Set(pinned)
      setVersions((prev) => (prev ?? []).filter((item) => !old.has(item.tag)))
      setPinned([])
    }
    setHits([])
    try {
      // Только точный тег или начало серии: «1.4» находит «1.4.0», но не
      // «1.11.4» — includes() бы её нашёл («1.4» живёт внутри «1.11.4»), и
      // это была ложная находка.
      const local = (versions ?? []).filter(
        (item) => item.tag === wanted || item.tag.startsWith(`${wanted}.`)
      )
      if (local.length > 0) {
        const tags = local.map((item) => item.tag)
        setHits(tags)
        // К первой находке: строка встаёт у верхнего края списка, а не по
        // центру — после «Найти» человек читает сверху вниз.
        requestAnimationFrame(() => {
          document.getElementById(`version-row-${tags[0]}`)?.scrollIntoView({ block: 'start' })
        })
        return
      }
      // Локально никого: спрашиваем GitHub по началу номера — «1.4» находит
      // всю серию, даже если она глубже загруженных страниц. Найденное
      // встаёт сверху и подсвечивается, а следующий поиск эти строки уберёт.
      const found = await window.hub.updates.searchVersions(componentKey, wanted)
      if (found.length > 0) {
        const tags = found.map((item) => item.tag)
        setVersions((prev) => [...found, ...(prev ?? []).filter((item) => !tags.includes(item.tag))])
        setPinned(tags)
        setHits(tags)
        requestAnimationFrame(() => {
          document.getElementById(`version-row-${tags[0]}`)?.scrollIntoView({ block: 'start' })
        })
      } else {
        setSearchMiss(true)
      }
    } finally {
      setSearchBusy(false)
    }
  }

  const install = async (tag: string): Promise<void> => {
    setBusy(tag)
    try {
      const result = await window.hub.updates.installVersion(componentKey, tag)
      toast({
        title: result.ok ? t('upd.installed_version_ok', { version: tag }) : t('upd.update_failed'),
        description: result.message,
        variant: result.ok ? 'success' : 'destructive'
      })
      if (result.ok) {
        onInstalled()
        onOpenChange(false)
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('upd.pick_title', { name })}</DialogTitle>
          <DialogDescription className="text-xs">{t('upd.pick_desc')}</DialogDescription>
        </DialogHeader>

        {/* Поиск точной версии: релизов у компонента бывает больше сотни,
            и листать до старого — не дело. */}
        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setSearchMiss(false)
              // Правка запроса гасит прошлую подсветку: она отвечала на тот
              // запрос, а не на этот.
              setHits([])
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void search()
            }}
            placeholder={t('upd.pick_search_placeholder')}
            className="h-8 text-xs"
          />
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 gap-1.5 text-xs"
            disabled={searchBusy || query.trim() === ''}
            onClick={() => void search()}
          >
            {searchBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />}
            {t('upd.pick_search')}
          </Button>
        </div>
        {searchMiss ? <p className="text-xs text-muted-foreground">{t('upd.pick_not_found')}</p> : null}

        <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
          {versions === null ? (
            <p className="flex items-center gap-2 py-6 justify-center text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('common.loading')}
            </p>
          ) : versions.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">{t('upd.list_failed')}</p>
          ) : (
            versions.map((item) => {
              const isCurrent = item.tag === current
              const isHit = hits.includes(item.tag)
              return (
                <div
                  key={item.tag}
                  id={`version-row-${item.tag}`}
                  className={cn(
                    'flex items-center gap-3 rounded-md border px-3 py-2 transition-colors',
                    isHit && 'border-success bg-success/10 ring-1 ring-success'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium tabular-nums">{item.tag}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {item.publishedAt.slice(0, 10) || '—'}
                    </p>
                  </div>
                  {isCurrent ? (
                    <Badge variant="muted">{t('upd.installed_tag')}</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1.5 text-xs"
                      disabled={busy !== null}
                      onClick={() => void install(item.tag)}
                    >
                      {busy === item.tag ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Download className="h-3 w-3" />
                      )}
                      {t('upd.install_this')}
                    </Button>
                  )}
                </div>
              )
            })
          )}

          {/* Конец списка: GitHub отдал меньше страницы — дальше релизов нет,
              кнопку прячем, чтобы не обещать то, чего нет. */}
          {hasMore && versions !== null ? (
            <Button
              variant="outline"
              size="sm"
              className="h-8 w-full text-xs"
              disabled={moreBusy}
              onClick={() => void loadMore()}
            >
              {moreBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              {t('upd.pick_more')}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
