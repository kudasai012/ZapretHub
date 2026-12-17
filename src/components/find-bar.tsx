import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, RefObject, TextareaHTMLAttributes } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { findMatches, stepMatch } from '@/lib/find'

/**
 * Поле с поиском (Ctrl+F): обычная textarea плюс плавающая строка поиска
 * в правом верхнем углу поля.
 *
 * Зачем так: Electron не даёт «найти на странице» из коробки, а в длинных
 * текстах (custom.bat, списки адресов, цели проверки) глазами искать
 * утомительно. Поиск работает и в режиме просмотра.
 *
 * Подсветка — НЕ выделением поля: Chromium не рисует программное выделение
 * в текстовом поле, пока поле не в фокусе, а фокус во время поиска живёт в
 * строке запроса (иначе Enter вставлял бы перевод строки в текст). Поэтому
 * поверх поля лежит прозрачная накладка: тот же текст прозрачными буквами,
 * совпадения — янтарными метками <mark>, текущее ярче. Чтобы метки легли
 * ровно на буквы, накладка получает ТЕ ЖЕ классы, что и поле (шрифт,
 * паддинги, рамка) — одинаковый CSS даёт одинаковую вёрстку; скриптом
 * компенсируется ширина скроллбара и прокрутка, а переносы (white-space,
 * overflow-wrap) копируются из вычисленных стилей поля по одному свойству —
 * shorthand вроде style.font ненадёжен и давал съезд «echo» → «cho of».
 * У накладки свой скроллбар запрещён inline-стилем: унаследованный от
 * классов поля overflow-y-auto иначе давал накладке собственный скроллбар,
 * и вёрстка расходилась на его ширину.
 *
 * Ручное выделение всегда обычное системное — янтарный цвет живёт только
 * в метках накладки. Esc закрывает поиск и снимает выделение: каретка
 * встаёт на конец найденного, ничего «застывшего» в поле не остаётся.
 *
 * Открытие: Ctrl+F (или Cmd+F) — по физической клавише (event.code), так
 * что раскладка не важна: Ctrl+А на русской — то же самое. Хоткей
 * срабатывает, только когда фокус УЖЕ в поле: сначала клик в текст, потом
 * Ctrl+F. Раньше единственное поле на странице перехватывало Ctrl+F
 * отовсюду и перекидывало человека в себя — хотел поиск в браузере,
 * а очутился в строке поиска программы.
 *
 * Управление: Enter — следующее, Shift+Enter — предыдущее, Esc — закрыть.
 * Повторный Ctrl+F при открытой строке возвращает фокус в запрос — он
 * выделен целиком, стереть или переписать можно сразу.
 */

/**
 * Подкрутка к совпадению. Посчитать строку делением на высоту строки
 * нельзя: длинные строки переносятся, и арифметика врёт. Поэтому рядом
 * строится невидимый двойник поля с текстом до совпадения — метка в конце
 * двойника показывает, где совпадение по высоте, с учётом переносов.
 */
function scrollToMatch(area: HTMLTextAreaElement, start: number): void {
  const mirror = document.createElement('div')
  const style = getComputedStyle(area)
  mirror.style.position = 'absolute'
  mirror.style.visibility = 'hidden'
  mirror.style.pointerEvents = 'none'
  mirror.style.whiteSpace = 'pre-wrap'
  mirror.style.overflowWrap = style.overflowWrap
  mirror.style.font = style.font
  mirror.style.lineHeight = style.lineHeight
  mirror.style.letterSpacing = style.letterSpacing
  mirror.style.tabSize = style.tabSize
  mirror.style.padding = style.padding
  mirror.style.border = style.border
  mirror.style.boxSizing = 'border-box'
  mirror.style.width = `${area.clientWidth}px`
  mirror.textContent = area.value.slice(0, start)
  const marker = document.createElement('span')
  marker.textContent = '​'
  mirror.appendChild(marker)
  area.parentElement?.appendChild(mirror)
  const top = marker.offsetTop
  mirror.remove()
  // Треть высоты сверху: совпадение видно с контекстом, а не прижато к краю.
  area.scrollTop = Math.max(0, top - area.clientHeight / 3)
}

interface Segment {
  key: string
  text: string
  /** Номер совпадения или -1 для обычного текста. */
  mark: number
}

/**
 * Накладка с подсветкой поверх поля: текст повторён прозрачным, совпадения
 * обёрнуты в <mark>. Виден только янтарный фон меток — буквы просвечивают
 * из настоящего поля под накладкой.
 *
 * Накладка получает классы самого поля (шрифт, паддинги, рамка, переносы):
 * так вёрстка совпадает с полем один в один, без копирования вычисленных
 * стилей скриптом (style.font и компания ненадёжны — shorthand может
 * прийти пустым, и тогда накладка в другом шрифте «съезжает» на символы).
 */
function MatchOverlay({
  area,
  className,
  text,
  matches,
  current
}: {
  area: RefObject<HTMLTextAreaElement>
  className: string | undefined
  text: string
  matches: { start: number; end: number }[]
  current: number
}) {
  const box = useRef<HTMLDivElement>(null)
  const pad = useRef<HTMLDivElement>(null)

  const segments = useMemo<Segment[]>(() => {
    const out: Segment[] = []
    let pos = 0
    matches.forEach((match, i) => {
      if (match.start > pos) out.push({ key: `t${i}`, text: text.slice(pos, match.start), mark: -1 })
      out.push({ key: `m${i}`, text: text.slice(match.start, match.end), mark: i })
      pos = match.end
    })
    if (pos < text.length) out.push({ key: 'tail', text: text.slice(pos), mark: -1 })
    return out
  }, [text, matches])

  // Прокрутка поля двигает текст накладки; ширина вертикального скроллбара
  // поля компенсируется правым паддингом — со скроллбаром поле уже, и без
  // компенсации точки переноса длинных строк расходятся.
  useEffect(() => {
    const field = area.current
    const boxEl = box.current
    const padEl = pad.current
    if (!field || !boxEl || !padEl) return
    const sync = () => {
      padEl.style.transform = `translate(${-field.scrollLeft}px, ${-field.scrollTop}px)`
    }
    const fit = () => {
      const style = getComputedStyle(field)
      const borderV = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0)
      const scrollW = field.offsetWidth - field.clientWidth - borderV
      const base = Number.parseFloat(style.paddingRight) || 0
      boxEl.style.paddingRight = `${base + scrollW}px`
      // Переносы и табуляция — по полю, свойство за свойством: shorthand
      // ненадёжен, а разные точки переноса — это съехавшие метки.
      if (style.whiteSpace) padEl.style.whiteSpace = style.whiteSpace
      if (style.overflowWrap) padEl.style.overflowWrap = style.overflowWrap
      if (style.wordBreak) padEl.style.wordBreak = style.wordBreak
      if (style.tabSize) padEl.style.tabSize = style.tabSize
      sync()
    }
    fit()
    field.addEventListener('scroll', sync, { passive: true })
    const observer = new ResizeObserver(fit)
    observer.observe(field)
    return () => {
      field.removeEventListener('scroll', sync)
      observer.disconnect()
    }
  }, [area])

  return (
    <div
      ref={box}
      aria-hidden
      className={cn(className, 'pointer-events-none absolute inset-0 select-none')}
      // overflow — только inline: унаследованный от классов поля
      // overflow-y-auto стоит в stylesheet позже overflow-hidden и давал бы
      // накладке собственный скроллбар — вёрстка расходилась на его ширину.
      style={{ background: 'transparent', color: 'transparent', borderColor: 'transparent', boxShadow: 'none', overflow: 'hidden', margin: 0 }}
    >
      <div ref={pad} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'break-word' }}>
        {segments.map((segment) =>
          segment.mark >= 0 ? (
            <mark
              key={segment.key}
              className={segment.mark === current ? 'find-mark find-mark-current' : 'find-mark'}
            >
              {segment.text}
            </mark>
          ) : (
            segment.text
          )
        )}
      </div>
    </div>
  )
}

function FindBar({
  root,
  area,
  text,
  className,
  open,
  setOpen,
  t
}: {
  root: RefObject<HTMLDivElement>
  area: RefObject<HTMLTextAreaElement>
  text: string
  className: string | undefined
  open: boolean
  setOpen: (open: boolean) => void
  t: (key: string) => string
}) {
  const [query, setQuery] = useState('')
  // «-1» — «ещё не ходили»: первый Enter ведёт к первому совпадению.
  const [index, setIndex] = useState(-1)
  const input = useRef<HTMLInputElement>(null)
  // «Открыто ли» нужно обработчику клавиш — тот живёт вне рендера.
  const openRef = useRef(false)
  openRef.current = open

  // Поле нормализует переводы строк: записанное в textarea значение
  // «a\r\nb» читается назад как «a\nb» (так велит спецификация HTML).
  // custom.bat с диска приезжает с CRLF, и совпадения, посчитанные по
  // тексту с «\r», вставали левее на число строк — вместо «echo»
  // подсвечивалось «ec ho». Ищем по тому же тексту, что видит поле.
  const displayText = useMemo(() => text.replace(/\r\n?/g, '\n'), [text])
  const matches = useMemo(() => findMatches(displayText, query), [displayText, query])

  // Единственное место, где совпадение попадает в поле: эффект следит за
  // номером и списком, а «далее/назад» только двигают номер.
  useEffect(() => {
    if (!open) return
    if (matches.length === 0) {
      if (index !== -1) setIndex(-1)
      return
    }
    if (index < 0 || index >= matches.length) {
      setIndex(0)
      return
    }
    const field = area.current
    const match = matches[index]
    if (!field || !match) return
    // Подсветка — накладкой, а выделение ставится «на будущее»: после Esc
    // фокус вернётся в поле, и найденное останется выделенным.
    field.setSelectionRange(match.start, match.end)
    scrollToMatch(field, match.start)
  }, [open, matches, index, area])

  const go = (direction: 1 | -1) => {
    setIndex((current) => stepMatch(current, matches.length, direction))
  }

  const close = () => {
    // Выделение за собой снимаем: после Esc поле с «застывшим» ярким куском
    // выглядит сломанным. Каретка встаёт на конец найденного — человек
    // продолжает правку ровно с того места, куда его принёс поиск.
    const field = area.current
    const match = matches[index]
    if (field && match) field.setSelectionRange(match.end, match.end)
    setOpen(false)
    // Назад в поле, чтобы печать продолжалась сразу.
    field?.focus({ preventScroll: true })
  }
  // Закрытие нужно и обработчику клавиш, а тот живёт вне рендера.
  const closeRef = useRef(close)
  closeRef.current = close

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // event.code, а не только event.key: с русской раскладкой та же
      // физическая клавиша даёт «а» вместо «f», и Ctrl+F молчал.
      const keyF = event.code === 'KeyF' || event.key.toLowerCase() === 'f' || event.key === 'а' || event.key === 'А'
      if ((event.ctrlKey || event.metaKey) && !event.altKey && keyF) {
        const mine = root.current?.contains(document.activeElement) ?? false
        // Фокус не в этом поле — хоткей не наш: поиск открывается только
        // после клика в текст, иначе Ctrl+F перекидывал бы человека в поле
        // со всей страницы.
        if (!mine) return
        event.preventDefault()
        if (openRef.current) {
          // Строка уже открыта, а человек успел уйти в текст: Ctrl+F
          // возвращает в запрос, и запрос выделяется целиком — стереть
          // его или переписать можно сразу, без мыши.
          input.current?.focus()
          input.current?.select()
          return
        }
        setOpen(true)
        // Выделенный в поле кусок — готовый запрос, как в редакторах.
        const field = area.current
        if (field) {
          const picked = field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
          if (picked && !picked.includes('\n')) {
            setQuery(picked)
            setIndex(-1)
          }
        }
      }
      // Esc, пока фокус в поле (строка открыта, но человек уже кликнул в
      // текст), — тоже «закрыть поиск».
      if (event.key === 'Escape' && openRef.current && (root.current?.contains(document.activeElement) ?? false)) {
        event.preventDefault()
        closeRef.current()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
    }
  }, [area, root, setOpen])

  // Фокус в строку — после отрисовки, когда поле ввода уже существует.
  // Без select(): выделенный запрос рисовался бы белой полосой прямо в
  // панели поиска. Выделение «стереть и ищи сразу» — только по повторному
  // Ctrl+F (см. обработчик клавиш), когда человек явно вернулся в запрос.
  useEffect(() => {
    if (!open) return
    input.current?.focus()
  }, [open])

  if (!open) return null

  const onBarKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      go(event.shiftKey ? -1 : 1)
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }

  const none = query.length > 0 && matches.length === 0
  return (
    <>
      {query.length > 0 && matches.length > 0 ? (
        <MatchOverlay area={area} className={className} text={displayText} matches={matches} current={index} />
      ) : null}
      <div className="absolute top-2 right-2 z-10 flex items-center gap-0.5 rounded-md border bg-popover p-1 shadow-md">
        <Search className="ml-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(-1)
          }}
          onKeyDown={onBarKey}
          placeholder={t('find.placeholder')}
          aria-label={t('find.placeholder')}
          spellCheck={false}
          // Фон и цвет заданы явно, не «прозрачный + наследование»: на части
          // машин поле рисовалось белым с чёрным текстом — пятном на тёмной
          // панели поиска.
          className="h-6 w-44 rounded-sm bg-background px-1 text-xs text-foreground outline-none placeholder:text-muted-foreground"
        />
        <span
          className={cn(
            'min-w-9 text-center text-[11px] tabular-nums select-none',
            none ? 'text-destructive' : 'text-muted-foreground'
          )}
          title={none ? t('find.no_matches') : undefined}
        >
          {matches.length > 0 ? `${index + 1}/${matches.length}` : '0/0'}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          disabled={matches.length === 0}
          onClick={() => go(-1)}
          title={t('find.prev')}
          aria-label={t('find.prev')}
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          disabled={matches.length === 0}
          onClick={() => go(1)}
          title={t('find.next')}
          aria-label={t('find.next')}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={close}
          title={t('find.close')}
          aria-label={t('find.close')}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </>
  )
}

export const TextareaWithFind = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement> & { t: (key: string) => string }
>(function TextareaWithFind({ t, value, className, ...props }, outerRef) {
  const root = useRef<HTMLDivElement>(null)
  const inner: { current: HTMLTextAreaElement | null } = useRef<HTMLTextAreaElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  // Ref пробрасываем вручную: снаружи может прийти и функция, и объект ref,
  // причём типизация forwardRef помечает current у объекта как read-only.
  const assignOuter = (node: HTMLTextAreaElement | null): void => {
    if (typeof outerRef === 'function') outerRef(node)
    else if (outerRef) (outerRef as { current: HTMLTextAreaElement | null }).current = node
  }
  return (
    <div ref={root} className="find-scope relative">
      <textarea
        ref={(node) => {
          inner.current = node
          assignOuter(node)
        }}
        value={value}
        className={className}
        {...props}
      />
      <FindBar
        root={root}
        area={inner}
        text={String(value ?? '')}
        className={className}
        open={findOpen}
        setOpen={setFindOpen}
        t={t}
      />
    </div>
  )
})
