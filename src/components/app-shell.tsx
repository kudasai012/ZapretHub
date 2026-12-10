import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowDownToLine,
  ChevronsLeft,
  FileCode2,
  Layers,
  PanelLeftClose,
  Power,
  RefreshCw,
  Settings as SettingsIcon,
  Zap
} from 'lucide-react'
import type {
  AppConfig,
  AppUpdateInfo,
  ComponentKey,
  ComponentSnapshot,
  HomeState,
  UpdateProgress
} from '@shared/contract'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { BypassDot, StatusDot, statusTone } from '@/components/status-dot'
import type { StatusTone } from '@/components/status-dot'
import { verdictOf } from '@/lib/verdict'
import { TitleBar } from '@/components/title-bar'
import { useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'

export type PageKey = 'home' | 'components' | 'custom' | 'diagnostics' | 'settings'

const NAV: { key: PageKey; icon: typeof Zap; labelKey: string }[] = [
  { key: 'home', icon: Zap, labelKey: 'nav.home' },
  { key: 'components', icon: Layers, labelKey: 'nav.components' },
  // Своя стратегия видна только тем, кто включил её в настройках: вкладка
  // даёт прямой доступ к custom.bat, и случайному человеку она не нужна.
  { key: 'custom', icon: FileCode2, labelKey: 'nav.custom' },
  { key: 'diagnostics', icon: Activity, labelKey: 'nav.diagnostics' },
  { key: 'settings', icon: SettingsIcon, labelKey: 'nav.settings' }
]

interface ShellProps {
  config: AppConfig
  home: HomeState | null
  page: PageKey
  onNavigate: (page: PageKey) => void
  onCollapse: (collapsed: boolean) => void
  /** Вышла новая версия программы: плашка висит, пока её не поставят. */
  appUpdate: AppUpdateInfo | null
  /**
   * Проверка в шапке нашла обновление программы.
   *
   * То же, что при проверке при запуске: плашка в меню и всплывающее
   * сообщение, человек сам решает, когда смотреть заметки.
   */
  onAppUpdate: (info: AppUpdateInfo) => void
  /** Открыть заметки к релизу. */
  onShowRelease: () => void
  /** Идёт скачивание, и его окно свёрнуто: показываем ход в меню. */
  progress: UpdateProgress | null
  /** Развернуть окно скачивания обратно. */
  onOpenProgress: () => void
  children: React.ReactNode
}

/**
 * Оболочка программы: верхняя полоса, боковое меню, содержимое страницы.
 *
 * Боковое меню разделено только тонкой линией справа — никаких цветных
 * кромок. Выбранный раздел отмечен подложкой, положение в меню видно и без
 * цвета.
 */
export function AppShell({
  config,
  home,
  page,
  onNavigate,
  onCollapse,
  appUpdate,
  onAppUpdate,
  onShowRelease,
  progress,
  onOpenProgress,
  children
}: ShellProps) {
  const t = useT(config.general.language)
  const collapsed = config.general.sidebarCollapsed
  const [pending, setPending] = useState(false)
  const [checking, setChecking] = useState(false)
  const scroll = useRef<HTMLElement>(null)

  // Каждый раздел открывается сверху.
  //
  // Само по себе прокручиваемое окно браузера запоминает положение: уходишь с
  // «Компонентов» в середину страницы, возвращаешься — а там та же середина,
  // и непонятно, с чего начинается раздел. Поэтому при смене раздела окно
  // возвращается в начало — как в обычной программе, где каждый раздел свой.
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [page])

  const anyRunning = home?.anyRunning ?? false

  const toggleAll = async () => {
    setPending(true)
    try {
      await (anyRunning ? window.hub.process.stopAll() : window.hub.process.startAll())
    } finally {
      setPending(false)
    }
  }

  /**
   * Проверка обновлений с ответом человеку.
   *
   * Раньше кнопка молчала: и когда обновление нашлось, и когда всё свежо, и
   * когда не было связи — на экране ничего не менялось, и казалось, что
   * кнопка не работает.
   *
   * Проверяем всё: компоненты (zapret и tg-ws-proxy) и саму программу. Про
   * компоненты отвечаем сразу, а обновление программы показываем как обычно —
   * плашкой в меню и всплывающим сообщением, без всяких вопросов: человек
   * сам решает, когда открыть заметки о выпуске.
   */
  const checkUpdates = async () => {
    setChecking(true)
    try {
      const found = await window.hub.updates.check(true)
      const count = found.checked.length
      toast({
        title: count > 0 ? t('upd.found_components', { count }) : t('upd.components_fresh'),
        variant: count > 0 ? 'success' : 'default'
      })
      const app = await window.hub.appUpdate.check(true)
      if (app.available && app.info) {
        // Плашка висит, пока обновление не поставят: человек мог и не заметить
        // сообщение, а версия никуда не денется.
        onAppUpdate(app.info)
        toast({ title: t('appupd.collapsed_hint', { version: app.info.latest }), variant: 'success' })
      }
    } catch (error) {
      // «Проверить» нажимали руками — промах сети говорим честно и по делу:
      // как починить (сеть, прокси), а не «всё пропало».
      const text = error instanceof Error ? error.message : String(error)
      const network = /network|fetch|timeout|ECONN|ENOTFOUND|ETIMEDOUT|отказ|сеть|curl/i.test(text)
      toast({
        title: t(network ? 'upd.check_failed_network' : 'upd.check_failed'),
        description: network ? undefined : text,
        variant: 'destructive'
      })
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar
          config={config}
          home={home}
          page={page}
          collapsed={collapsed}
          onNavigate={onNavigate}
          appUpdate={appUpdate}
          onShowRelease={onShowRelease}
          progress={progress}
          onOpenProgress={onOpenProgress}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="titlebar-drag flex h-12 shrink-0 items-center gap-2 border-b bg-background px-5 select-none">
            <Button
              variant="ghost"
              size="icon"
              className="titlebar-no-drag h-8 w-8 text-muted-foreground"
              onClick={() => onCollapse(!collapsed)}
              aria-label={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
              title={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
            >
              {collapsed ? <PanelLeftClose className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
            </Button>

            <Separator orientation="vertical" className="mx-1 h-5" />

            <span className="text-sm text-muted-foreground">
              {t(NAV.find((item) => item.key === page)?.labelKey ?? 'app.name')}
            </span>

            <div className="flex-1" />

            {/* Статус компонентов в шапке — за настройкой. Выкл: только
                проверка обновлений и мастер-кнопка. */}
            {config.general.headerComponents ? <ComponentToggles home={home} t={t} /> : null}

            <Button
              variant="ghost"
              size="icon"
              className="titlebar-no-drag relative h-8 w-8 text-muted-foreground"
              disabled={checking}
              onClick={() => void checkUpdates()}
              aria-label={t('upd.check')}
              title={appUpdate ? t('appupd.collapsed_hint', { version: appUpdate.latest }) : t('upd.check')}
            >
              <RefreshCw className={cn('h-4 w-4', checking && 'animate-spin-slow')} />
              {/* Точка на кнопке проверки: обновление есть, даже если меню
                  свёрнуто и плашка в него не влезла. */}
              {appUpdate ? (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />
              ) : null}
            </Button>

            <Button
              size="sm"
              className="titlebar-no-drag h-8 gap-2"
              onClick={() => void toggleAll()}
              disabled={pending}
            >
              <Power className="h-3.5 w-3.5" />
              {anyRunning ? t('action.stop_all') : t('action.start_all')}
            </Button>
          </header>

          <main ref={scroll} className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-5xl px-6 py-6">{children}</div>
          </main>
        </div>
      </div>
    </div>
  )
}

function Sidebar({
  config,
  home,
  page,
  collapsed,
  onNavigate,
  appUpdate,
  onShowRelease,
  progress,
  onOpenProgress
}: {
  config: AppConfig
  home: HomeState | null
  page: PageKey
  collapsed: boolean
  onNavigate: (page: PageKey) => void
  appUpdate: AppUpdateInfo | null
  onShowRelease: () => void
  progress: UpdateProgress | null
  onOpenProgress: () => void
}) {
  const t = useT(config.general.language)
  return (
    <aside
      className={cn(
        'flex shrink-0 flex-col border-r bg-background transition-[width] duration-200',
        collapsed ? 'w-[68px]' : 'w-[224px]'
      )}
    >
      {/* Название программы здесь убрано: оно написано в самой верхней полосе,
          рядом с кнопками окна, и второй раз занимать место незачем. Поэтому
          разделы начинаются сразу сверху. */}
      <nav className="flex-1 space-y-1 p-2 pt-3" aria-label={t('nav.sections')}>
        {NAV.filter((item) => item.key !== 'custom' || config.zapret.customBat).map((item) => {
          const Icon = item.icon
          const active = page === item.key
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavigate(item.key)}
              title={collapsed ? t(item.labelKey) : undefined}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-[15px] font-medium transition-colors',
                'hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
                collapsed && 'justify-center px-0'
              )}
            >
              {/* В свёрнутом виде иконка — единственное, что осталось от
                  раздела, поэтому она крупная и с запасом по нажатию. */}
              <Icon className={cn('shrink-0', collapsed ? 'h-6 w-6' : 'h-5 w-5')} />
              {!collapsed ? <span className="truncate">{t(item.labelKey)}</span> : null}
            </button>
          )
        })}
      </nav>

      <Separator />

      {/* Плашка «вышла новая версия» живёт в развёрнутом меню. Свёрнутое —
          узкое, и тексту в него не влезть, поэтому там одна иконка с точкой:
          щелчок открывает то же окно с заметками к релизу. */}
      {appUpdate ? (
        collapsed ? (
          <UpdateIcon info={appUpdate} t={t} onOpen={onShowRelease} />
        ) : (
          <UpdateNotice info={appUpdate} t={t} onOpen={onShowRelease} />
        )
      ) : null}

      {/* Свёрнутое скачивание: видно, что оно идёт и сколько осталось, и
          щелчок возвращает окно на место. */}
      {progress ? (
        <div className={cn('p-2', collapsed && 'flex justify-center')}>
          <button
            type="button"
            onClick={onOpenProgress}
            title={t('upd.progress_sidebar')}
            className={cn(
              'w-full space-y-1.5 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent',
              collapsed && 'flex justify-center px-0'
            )}
          >
            {!collapsed ? (
              <>
                <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">{t('upd.progress_sidebar')}</span>
                  <span className="shrink-0 tabular-nums">{progress.percent}%</span>
                </span>
                <span className="block h-1 w-full overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-primary transition-[width] duration-200"
                    style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }}
                  />
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {progress.message}
                </span>
              </>
            ) : (
              <RefreshCw className="h-4 w-4 animate-spin-slow text-muted-foreground" />
            )}
          </button>
        </div>
      ) : null}

      <div className={cn('p-2', collapsed && 'flex justify-center')}>
        <SidebarStatus home={home} t={t} collapsed={collapsed} />
      </div>
    </aside>
  )
}

/**
 * Плашка «вышла новая версия Zapret Hub».
 *
 * Стоит в боковом меню, а не в настройках, — и остаётся там, пока обновление
 * не поставят: человек не обязан сам проверять, достаточно видеть. Кнопки
 * «закрыть» нет намеренно. Щелчок открывает заметки к релизу, чтобы было
 * понятно, что ставить.
 */
function UpdateNotice({
  info,
  t,
  onOpen
}: {
  info: AppUpdateInfo
  t: (key: string, params?: Record<string, string | number>) => string
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="m-2 block w-[calc(100%-16px)] space-y-1.5 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-left transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="block text-xs font-medium">
        {t('appupd.new_version', { version: info.latest })}
      </span>
      <span className="block text-[11px] text-muted-foreground">{t('appupd.whats_new')}</span>
    </button>
  )
}

/**
 * Свёрнутое меню: одна иконка вместо плашки.
 *
 * Место в узком меню одно, поэтому новую версию показывает не текст, а
 * значок «скачать» с точкой. Точка круглой формы — как точка состояния внизу,
 * чтобы не спутать с чем-то ещё. Щелчок ведёт туда же, куда и плашка: к
 * заметкам релиза, где кнопка «Обновить сейчас».
 */
function UpdateIcon({
  info,
  t,
  onOpen
}: {
  info: AppUpdateInfo
  t: (key: string, params?: Record<string, string | number>) => string
  onOpen: () => void
}) {
  return (
    <div className="flex justify-center p-2">
      <button
        type="button"
        onClick={onOpen}
        title={t('appupd.collapsed_hint', { version: info.latest })}
        aria-label={t('appupd.collapsed_hint', { version: info.latest })}
        className="relative flex h-10 w-10 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary transition-colors hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <ArrowDownToLine className="h-5 w-5" />
        <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" />
      </button>
    </div>
  )
}

/**
 * Сводка обхода внизу меню — только сообщение, без выключателя.
 *
 * Раньше здесь висела плашка «Компоненты работают»: она не говорила, какой
 * именно компонент стоит, и при аварии выглядела точь-в-точь как при
 * выключенном обходе. Теперь это две части: общая строка состояния словами и
 * строка на каждый компонент.
 *
 * Выключателем сводка больше не служит: пускать обход можно из шапки (кнопка
 * на любой странице) и картой на Главной — три выключателя на одном экране
 * только мешали. Здесь осталось состояние, чтобы человек видел его, не уходя
 * с текущей страницы.
 */
function SidebarStatus({
  home,
  t,
  collapsed
}: {
  home: HomeState | null
  t: (key: string, params?: Record<string, string | number>) => string
  collapsed: boolean
}) {
  const verdict = verdictOf(t, [home?.zapret ?? null, home?.tgws ?? null])
  const title = verdict.detail ? `${verdict.headline} · ${verdict.detail}` : verdict.headline

  /* Состояние каждого компонента: точка обхода делится пополам, когда
     компоненты живут по-разному. */
  const tones: StatusTone[] = [home?.zapret, home?.tgws].map((snapshot) =>
    snapshot && snapshot.installed ? statusTone(snapshot.status) : 'stopped'
  )

  /* В свёрнутом меню места нет: остаётся одна точка, но та же — половинчатая,
     если компоненты расходятся. Подсказка называет состояние словами. */
  if (collapsed) {
    return (
      <div title={title} aria-label={title} className="flex justify-center py-1">
        <BypassDot tones={tones} className="h-4 w-4" />
      </div>
    )
  }

  return (
    <div className="space-y-1.5 rounded-md border px-2.5 py-2">
      <span className="flex items-center gap-2">
        <BypassDot tones={tones} className="mt-px h-3 w-3" />
        <span className="truncate text-xs font-medium">{verdict.headline}</span>
      </span>

      <span className="block space-y-1">
        {[home?.zapret, home?.tgws].map((snapshot) =>
          snapshot ? (
            <span key={snapshot.key} className="flex items-center gap-1.5">
              <StatusDot tone={statusTone(snapshot.status)} />
              <span className="truncate text-[11px] text-muted-foreground">
                {snapshot.key === 'zapret' ? t('nav.zapret') : t('nav.tgws')}
              </span>
              <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                {snapshot.installed ? t(`home.state_${snapshot.status}`) : t('common.not_installed')}
              </span>
            </span>
          ) : null
        )}
      </span>
    </div>
  )
}

/**
 * Кнопки обоих компонентов в шапке.
 *
 * Нажатие запускает или останавливает **один** компонент, а не всё сразу:
 * zapret и TG WS Proxy — разные обходы, и включать их вместе чаще всего не
 * нужно. Цвет точки показывает, что происходит прямо сейчас.
 */
function ComponentToggles({
  home,
  t
}: {
  home: HomeState | null
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const [pending, setPending] = useState<ComponentKey | null>(null)

  if (!home) return null

  const toggle = async (snapshot: ComponentSnapshot) => {
    setPending(snapshot.key)
    try {
      if (snapshot.status === 'running') await window.hub.process.stop(snapshot.key)
      else await window.hub.process.start(snapshot.key)
    } finally {
      setPending(null)
    }
  }

  // Кнопки только установленных компонентов: неустановленному в шапке нечего
  // показывать — ни статуса, ни пуска. Раньше он висел полупрозрачным
  // серым и выглядел как сломанный, а не как отсутствующий.
  const shown = [home.zapret, home.tgws].filter((snapshot) => snapshot.installed)
  if (shown.length === 0) return null

  return (
    <div className="titlebar-no-drag flex items-center gap-1">
      {shown.map((snapshot) => {
        const running = snapshot.status === 'running'
        const label = t(snapshot.key === 'zapret' ? 'nav.zapret' : 'nav.tgws')
        return (
          <button
            key={snapshot.key}
            type="button"
            disabled={pending !== null}
            onClick={() => void toggle(snapshot)}
            title={running ? t('action.stop') : t('action.start')}
            aria-pressed={running}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors',
              'disabled:cursor-not-allowed disabled:opacity-50',
              'hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              running ? 'border-transparent bg-accent text-accent-foreground' : 'text-muted-foreground'
            )}
          >
            <StatusDot tone={statusTone(snapshot.status)} />
            {label}
          </button>
        )
      })}
    </div>
  )
}
