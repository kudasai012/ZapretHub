import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Gamepad2,
  Globe,
  ListTree,
  Loader2,
  Pencil,
  Radio,
  RotateCcw,
  Route,
  Server,
  Trash2,
  Zap
} from 'lucide-react'
import type {
  AppConfig,
  ComponentKey,
  Lang,
  ComponentVersion,
  TgwsState,
  UpdateInfo,
  ZapretState
} from '@shared/contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { StatusDot, statusTone } from '@/components/status-dot'
import { TextareaWithFind } from '@/components/find-bar'
import { cn, useLastShown } from '@/lib/utils'
import { listNote, listTitle } from '@/lib/list-names'
import { useAction, useT } from '@/hooks/use-hub'
import { useRemembered } from '@/lib/utils'
import { toast } from '@/hooks/use-toast'
import { VersionPicker, VersionPickButton } from '@/components/version-picker'

/**
 * Страница компонентов: настройки каждого обхода отдельно.
 *
 * Панели свёртываются нажатием на название — как в прежней версии: когда
 * оба обхода настроены, незачем видеть оба набора полей сразу.
 */
export function ComponentsPage({
  config,
  zapret,
  onRefresh
}: {
  config: AppConfig
  zapret: ZapretState | null
  onRefresh: () => void
}) {
  const t = useT(config.general.language)
  const [tgws, setTgws] = useState<TgwsState | null>(null)
  const [available, setAvailable] = useState<UpdateInfo[]>([])
  /** Что известно о версии каждого компонента: и когда обновление есть, и когда его нет. */
  const [versions, setVersions] = useState<ComponentVersion[]>([])
  /** Окно «Проверить обновления». */
  const [updatesOpen, setUpdatesOpen] = useState(false)
  // Какой компонент сейчас выбирает версию: окно одно на оба.
  const [pickerKey, setPickerKey] = useState<ComponentKey | null>(null)
  // Какой компонент спрашивает «точно удалить?»: окно одно на оба.
  // Переустановки здесь нет нарочно: выбор версии — дело настроек.
  const [removeKey, setRemoveKey] = useState<ComponentKey | null>(null)
  // Заголовок окна рисуем по последнему показанному: при закрытии removeKey
  // уже null, а окно ещё гаснет — иначе заголовок пропадал раньше самого окна.
  const shownRemove = useLastShown(removeKey)
  const [removeBusy, setRemoveBusy] = useState(false)
  // свёрнутость панелей запоминается: сменил раздел — вернулся, всё как оставил
  const [openZapret, setOpenZapret] = useRemembered('zapret.panel.zapret', true)
  const [openTgws, setOpenTgws] = useRemembered('zapret.panel.tgws', true)

  const refresh = useCallback(async () => {
    setTgws(await window.hub.tgws.snapshot())
  }, [])

  // Кнопки «Перечитать сведения» здесь больше нет: состояние и так приходит
  // событиями от главного процесса, и кнопка ничего не меняла на экране.
  // Состояние переспрашивается само после установки и обновления.

  useEffect(() => {
    void refresh()
    const off = window.hub.on('tgws:state', setTgws)
    // версии спрашиваем молча: «Доступно 1.10.4» под названием компонента
    void checkVersions(false, true).catch(() => {})
    return off
  }, [refresh])

  /**
   * После установки или обновления версии спрашиваем заново.
   *
   * Иначе плашка «Доступно 1.10.4» остаётся висеть над компонентом, который
   * только что обновили, — и человек не понимает, обновилось или нет.
   */
  /**
   * Спрашивает версии у главного процесса.
   *
   * Ответ честный: про каждый компонент известно, удалось ли спросить GitHub.
   * Без этого «всё свежее» и «проверить не удалось» выглядели одинаково.
   */
  const checkVersions = useCallback(
    // quiet — проверка не по просьбе человека (вход на страницу, обновление
    // после установки): промах сети окном не показываем, версии сами
    // скажут «не удалось узнать».
    (force: boolean, quiet = false) =>
      window.hub.updates.check(force, quiet).then((result) => {
        setAvailable(result.checked)
        setVersions(result.versions)
        return result
      }),
    []
  )

  const versionsChanged = useCallback(() => {
    void checkVersions(true, true)
  }, [checkVersions])

  /**
   * Удалить компонент с диска: папка стирается, обход гаснет, панель
   * прячется. После удаления версии переспрашиваем: у пустого места нет ни
   * текущей версии, ни обновлений.
   */
  const removeComponentNow = async () => {
    if (!removeKey) return
    setRemoveBusy(true)
    try {
      const result = await window.hub.updates.remove(removeKey)
      toast({
        title: result.ok ? t('upd.remove_done') : t('upd.remove_failed'),
        description: result.message,
        variant: result.ok ? 'success' : 'destructive'
      })
      if (result.ok) {
        setRemoveKey(null)
        onRefresh()
        void refresh()
        versionsChanged()
      }
    } finally {
      setRemoveBusy(false)
    }
  }

  const installed = { zapret: zapret?.installed ?? false, tgws: tgws?.installed ?? false }
  const anyUpdate = available.length > 0

  /** Сводка по компоненту: ту же порцию сведений видит и окно обновлений. */
  const stateOf = (key: ComponentKey): ComponentVersion | null =>
    versions.find((item) => item.key === key) ?? null

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t('components.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('components.subtitle')}</p>
        </div>

        {/* Проверка обновлений. Раньше здесь была кнопка «Обновить всё»:
            при её нажатии компоненты перекачивались заново, даже когда
            обновляться было нечему. Теперь кнопка только спрашивает GitHub,
            а обновляет человек — в окне, где видно обе версии. */}
        <Button size="sm" onClick={() => setUpdatesOpen(true)}>
          <RotateCcw className="h-3.5 w-3.5" />
          {t('upd.check_all')}
          {anyUpdate ? ` · ${available.length}` : ''}
        </Button>
      </header>

      <UpdatesDialog
        open={updatesOpen}
        onOpenChange={setUpdatesOpen}
        versions={versions}
        installed={installed}
        onCheck={() => checkVersions(true)}
        onRefresh={() => {
          onRefresh()
          void refresh()
        }}
        t={t}
      />

      <VersionPicker
        open={pickerKey !== null}
        onOpenChange={(open) => !open && setPickerKey(null)}
        componentKey={pickerKey ?? 'zapret'}
        name={pickerKey === 'tgws' ? 'tg-ws-proxy' : 'zapret-discord-youtube'}
        current={pickerKey ? (stateOf(pickerKey)?.current ?? '') : ''}
        lang={config.general.language}
        onInstalled={() => {
          onRefresh()
          void refresh()
        }}
      />

      {/* Подтверждение удаления: команда стирает папку, поэтому спрашиваем.
          Кнопки «Переустановить» здесь нет: выбор версии живёт в настройках,
          а это окно отвечает на один вопрос — стирать или нет. */}
      <Dialog open={removeKey !== null} onOpenChange={(open) => !open && setRemoveKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {shownRemove
                ? t('comp.remove_title', { name: shownRemove === 'tgws' ? 'tg-ws-proxy' : 'zapret-discord-youtube' })
                : ''}
            </DialogTitle>
            <DialogDescription className="text-xs">{t('comp.remove_body')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveKey(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" disabled={removeBusy} onClick={() => void removeComponentNow()}>
              {removeBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              {t('upd.remove_confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ZapretPanel
        config={config}
        zapret={zapret}
        state={stateOf('zapret')}
        open={openZapret}
        onToggleOpen={() => setOpenZapret(!openZapret)}
        onRefresh={onRefresh}
        onUpdated={versionsChanged}
        onPickVersion={() => setPickerKey('zapret')}
        onRemove={() => setRemoveKey('zapret')}
        t={t}
      />

      <TgwsPanel
        tgws={tgws}
        state={stateOf('tgws')}
        open={openTgws}
        onToggleOpen={() => setOpenTgws(!openTgws)}
        onRefresh={onRefresh}
        onUpdated={versionsChanged}
        onPickVersion={() => setPickerKey('tgws')}
        onRemove={() => setRemoveKey('tgws')}
        lang={config.general.language}
        t={t}
      />
    </div>
  )
}

/**
 * Окно «Проверить обновления».
 *
 * Раньше на странице висела кнопка «Обновить всё»: она молча перекачивала
 * оба компонента, даже когда обновляться было нечему. Теперь кнопка только
 * спрашивает GitHub, а решение принимает человек — видя обе версии рядом:
 * какая стоит и какая вышла. Кнопка «Обновить» доступна только там, где
 * обновление и правда есть.
 */
function UpdatesDialog({
  open,
  onOpenChange,
  versions,
  installed,
  onCheck,
  onRefresh,
  t
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  versions: ComponentVersion[]
  installed: Record<ComponentKey, boolean>
  onCheck: () => Promise<unknown>
  onRefresh: () => void
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState<ComponentKey | null>(null)

  // Открыли — сразу спрашиваем GitHub: человек пришёл за свежими сведениями,
  // а не за теми, что программа запомнила при запуске.
  useEffect(() => {
    if (!open) return
    setChecking(true)
    void onCheck().finally(() => setChecking(false))
  }, [open])

  const apply = async (key: ComponentKey) => {
    setBusy(key)
    try {
      const result = await window.hub.updates.apply(key)
      toast({
        title: result.ok ? t('upd.updated') : t('upd.update_failed'),
        description: result.message,
        variant: result.ok ? 'success' : 'destructive'
      })
      onRefresh()
      // после обновления версии другие: переспрашиваем, чтобы кнопка погасла
      setChecking(true)
      await onCheck()
    } finally {
      setChecking(false)
      setBusy(null)
    }
  }

  const rows = (['zapret', 'tgws'] as ComponentKey[]).map((key) => {
    const item = versions.find((entry) => entry.key === key) ?? null
    const isInstalled = installed[key]
    const canUpdate = isInstalled && item?.hasUpdate === true
    const note = !item
      ? t('common.loading')
      : !item.known
        ? t('upd.no_info_short')
        : item.hasUpdate
          ? `${t('upd.latest_short')} ${item.latest}`
          : t('upd.up_to_date_short')

    return (
      <div key={key} className="flex items-center gap-3 rounded-md border px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{key === 'zapret' ? t('nav.zapret') : t('nav.tgws')}</p>
          <p className="truncate text-xs text-muted-foreground">
            {t('upd.installed')} {item?.current || '—'} · {note}
          </p>
        </div>
        <Button
          size="sm"
          variant={canUpdate || !isInstalled ? 'default' : 'outline'}
          className="shrink-0"
          disabled={busy !== null || checking || (isInstalled && !canUpdate)}
          onClick={() => void apply(key)}
          title={isInstalled && !canUpdate ? t('upd.actual_all') : ''}
        >
          {busy === key ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : checking ? (
            <RotateCcw className="h-3.5 w-3.5" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          {isInstalled ? t('upd.update_one') : t('upd.install_one')}
        </Button>
      </div>
    )
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="data-[state=closed]:animate-none sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('upd.check_all')}</DialogTitle>
          <DialogDescription className="text-xs">{t('upd.check_dialog_hint')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          {checking ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('upd.checking')}
            </p>
          ) : null}
          {rows}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Шапка панели: нажатие на название сворачивает и разворачивает её.
 *
 * Кнопка установки стоит рядом со статусом версии: статус и действие по нему
 * должны быть в одном месте, иначе приходится искать кнопку внизу панели, а
 * версию читать сверху.
 */
function PanelHeader({
  icon,
  title,
  subtitle,
  installed,
  version,
  state,
  open,
  onToggle,
  onApply,
  onPickVersion,
  lang,
  t
}: {
  icon: React.ReactNode
  title: string
  subtitle: string
  installed: boolean
  /** Какая версия стоит: видно даже тогда, когда свежую узнать не удалось. */
  version: string
  /** Что известно о версии: вышла ли новая и удалось ли спросить GitHub. */
  state: ComponentVersion | null
  open: boolean
  onToggle: () => void
  onApply: () => void
  /** Открыть выбор версии: человек решает сам, какую ставить. */
  onPickVersion: () => void
  lang: Lang
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  /*
   * Кнопка только по делу: «Установить» — когда компонента нет, «Обновить» —
   * когда вышла новая версия. Раньше «Обновить» стояла всегда, и нажатие
   * перекачивало компонент заново, хотя обновляться было нечему.
   *
   * Надпись следует за правдой и не мигает: версию называем устаревшей только
   * когда точно знаем, что на GitHub вышла другая. Проверки не было — проверка
   * выключена или до GitHub не достучались — пишем просто что стоит. Раньше
   * в этом случае вспыхивала «устаревшая версия» и тут же сменялась
   * «установлено»: человек видел про себя неправду на первом же кадре.
   */
  const outdated = installed && state?.hasUpdate === true
  // GitHub молчит — обновлять нечего, а установить компонент можно и из
  // архива рядом: не прячем кнопку, меняем дело. Раньше вместо «установить»
  // стояла «обновить», и нажатие умирало в ошибку сети.
  const installOffline = !installed && state != null && state.known === false && state.unknownReason === 'network'
  const showApply = !installed || outdated
  const knownVersion = version && version !== '—'
  const shownVersion = state?.current || version
  return (
    <CardHeader className="p-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        title={t('comp.panel_hint')}
        className="flex w-full items-center gap-3 p-5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border bg-muted/40">
          {icon}
        </span>

        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>
        </span>

        {/* Кнопка вне области сворачивания: щелчок по ней не должен
            складывать панель. Стоит слева от статуса версии — сначала
            действие, потом его результат. */}
        {showApply ? (
          <span
            className="shrink-0"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            role="presentation"
          >
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1.5 text-xs"
              onClick={onApply}
              title={t(installOffline ? 'upd.install_offline_hint' : !installed ? 'upd.install_one' : 'upd.update_one')}
            >
              <Download className="h-3 w-3" />
              {installOffline ? t('upd.install_offline') : !installed ? t('upd.install_one') : t('upd.update_one')}
            </Button>
          </span>
        ) : null}

        {/* Выбор версии вручную: откат после плохого релиза или переход
            раньше, чем его отметили последним. Как и «Установить», кнопка
            не должна складывать панель — щелчок глушим. */}
        <span
          className="shrink-0"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          role="presentation"
        >
          <VersionPickButton lang={lang} onClick={onPickVersion} />
        </span>

        {/* Мини-окно версии: что стоит и что вышло. */}
        <span className="flex shrink-0 items-center gap-1.5">
          {!installed ? (
            <Badge variant="warning">{t('common.not_installed')}</Badge>
          ) : outdated ? (
            <Badge variant="warning">{t('upd.outdated_version', { version: shownVersion })}</Badge>
          ) : knownVersion ? (
            <Badge variant="muted">
              {t('comp.installed_version')} {shownVersion}
            </Badge>
          ) : null}

        </span>

        <ChevronDown
          className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')}
        />
      </button>
    </CardHeader>
  )
}

/**
 * Папка пакета на диске.
 *
 * Показываем её только когда имя необычное: программа умеет находить пакет
 * там, где его положили (прежняя версия, распакованный архив, ручная
 * раскладка), и человеку важно видеть, откуда взялись файлы — иначе
 * непонятно, откуда вдруг работает обход, которого «не установлен».
 */
function FolderNote({
  dir,
  standard,
  t
}: {
  dir: string
  standard: RegExp
  t: (key: string) => string
}) {
  if (!dir || standard.test(dir)) return null
  return (
    <p className="text-[11px] text-muted-foreground" title={dir}>
      {t('comp.folder_found')}: <span className="font-mono">{dir}</span>
    </p>
  )
}

/**
 * Раздел панели: заголовок с иконкой, подпись и содержимое.
 *
 * Раньше все разделы панели выглядели одинаково — просто подпись и поле под
 * ней, — и глазами приходилось искать, где Game Filter, а где списки. Теперь у
 * каждого раздела свой значок и своя подложка: разделы читаются по иконкам, а
 * не по расстоянию между ними.
 */
function Section({
  icon,
  title,
  hint,
  children,
  tone = 'plain'
}: {
  icon: React.ReactNode
  title: string
  hint?: string
  children: React.ReactNode
  /** plain — обычный раздел, soft — с подложкой, чтобы чередоваться. */
  tone?: 'plain' | 'soft'
}) {
  return (
    <section
      className={cn(
        'space-y-3 rounded-md p-3.5',
        tone === 'soft' ? 'border bg-muted/20' : 'border border-transparent'
      )}
    >
      <header className="flex items-center gap-2.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
          {icon}
        </span>
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold leading-tight">{title}</h3>
          {hint ? <p className="text-[11px] leading-tight text-muted-foreground">{hint}</p> : null}
        </div>
      </header>
      {children}
    </section>
  )
}

/** Иконки разделов: по одному значку на смысл, чтобы раздел узнавался. */
const SECTION_ICONS = {
  status: <Activity className="h-3.5 w-3.5" />,
  strategy: <Route className="h-3.5 w-3.5" />,
  game: <Gamepad2 className="h-3.5 w-3.5" />,
  ipset: <Globe className="h-3.5 w-3.5" />,
  lists: <ListTree className="h-3.5 w-3.5" />,
  service: <Server className="h-3.5 w-3.5" />,
  proxy: <Radio className="h-3.5 w-3.5" />
}

// ------------------------------------------------------------------ zapret

function ZapretPanel({
  config,
  zapret,
  state,
  open,
  onToggleOpen,
  onRefresh,
  onUpdated,
  onPickVersion,
  onRemove,
  t
}: {
  config: AppConfig
  zapret: ZapretState | null
  state: ComponentVersion | null
  open: boolean
  onToggleOpen: () => void
  onRefresh: () => void
  /** Компонент обновился: версии на экране пора переспросить. */
  onUpdated: () => void
  /** Открыть выбор версии вручную. */
  onPickVersion: () => void
  /** Спросить подтверждение и стереть компонент с диска. */
  onRemove: () => void
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const action = useAction(t)
  const [listName, setListName] = useState<string | null>(null)
  const [listText, setListText] = useState('')
  const [busy, setBusy] = useState(false)
  /** Само поле списка: нужно, чтобы вернуть прокрутку в начало. */
  const listField = useRef<HTMLTextAreaElement | null>(null)
  /** Ставит или обновляет компонент; кнопка стоит в шапке панели. */
  const applyUpdate = () => {
    void action(window.hub.updates.apply('zapret'), {
      success: t('upd.download'),
      failure: t('upd.update_failed')
    }).then((result) => {
      if (!result) return
      onRefresh()
      onUpdated()
    })
  }

  /**
   * Держим список в конце.
   *
   * Адреса дописывают вниз, поэтому человеку нужен хвост: он открывает файл,
   * чтобы добавить строку в конец, а не чтобы читать начало. Курсор ставим
   * туда же — в самый конец текста, чтобы можно было сразу печатать.
   */
  const scrollToListEnd = useRef(false)

  useEffect(() => {
    if (!scrollToListEnd.current) return
    scrollToListEnd.current = false
    const field = listField.current
    if (!field) return
    field.setSelectionRange(field.value.length, field.value.length)
    field.scrollTop = field.scrollHeight
  }, [listText])

  if (!zapret) return null

  const openList = async (name: string) => {
    // Сначала читаем файл, потом показываем поле: поле рождается сразу с
    // текстом, иначе прокрутку уводит туда, где оказался курсор.
    const text = await window.hub.zapret.readList(name)
    setListText(text)
    setListName(name)
    // в конец — туда, куда дописывают адреса
    scrollToListEnd.current = true
  }

  /**
   * Стратегия, списки, игровой фильтр и режим IPSet — всё это части командной
   * строки winws, которую он разобрал при запуске. Без перезапуска такая правка
   * просто лежит в файле настроек, а обход продолжает работать по-старому:
   * человек меняет настройку, получает «применено» и не видит разницы. Поэтому
   * каждая такая правка перезапускает обход — или честно говорит, что применится
   * при следующем запуске, если обход сейчас выключен.
   */
  const restartIfRunning = async (): Promise<{ ok: boolean; reason: string; stoppedByUser?: boolean }> => {
    // «Запускается» — тоже живой: без перезапуска поднимающийся winws
    // останется со старой настройкой. Пропускаем только честный «остановлен».
    if (zapret.status === 'stopped') return { ok: true, reason: '' }
    // Одна команда вместо stop+start: остановка дождётся свободного фильтра
    // WinDivert, и запуск не упрётся в занятую прежнюю копию.
    const restarted = await window.hub.process.restart('zapret')
    // «запуск остановлен» — человек сам нажал «стоп» посреди перезапуска:
    // это не сбой, но обход теперь стоит, и формулировка на экране должна
    // быть «применится при следующем запуске», а не «перезапущен».
    if (!restarted.ok && /остановлен/.test(restarted.reason)) {
      return { ok: true, reason: '', stoppedByUser: true }
    }
    if (restarted.ok) onRefresh()
    return restarted
  }

  /** Правка настройки + перезапуск обхода + честный ответ на экране. */
  const applyCommandLine = async (
    save: () => Promise<unknown>,
    wasRunning: boolean,
    restarted: string,
    stopped: string
  ) => {
    setBusy(true)
    try {
      // Запись может отказать (например, стратегия — во время прогона:
      // прогон пишет её в конфиг сам и затёр бы чужой выбор). Отказ — не
      // молчим и не роняем промис, а говорим причину.
      try {
        await save()
      } catch (error) {
        toast({
          title: t('zapret.restart_failed', { error: error instanceof Error ? error.message : String(error) }),
          variant: 'destructive'
        })
        return
      }
      onRefresh()
      const result = await restartIfRunning()
      if (!result.ok) {
        toast({ title: t('zapret.restart_failed', { error: result.reason }), variant: 'destructive' })
        return
      }
      // Остановлено самим человеком посреди перезапуска — это ветка
      // «применится при следующем запуске», как если бы обход и стоял.
      toast({ title: wasRunning && !result.stoppedByUser ? restarted : stopped, variant: 'success' })
    } finally {
      setBusy(false)
    }
  }

  const applyStrategy = async (name: string) => {
    await applyCommandLine(
      () => window.hub.zapret.setStrategy(name),
      zapret.status !== 'stopped',
      t('zapret.strategy_restarted', { name }),
      t('zapret.strategy_applied', { name })
    )
  }

  // Список меняет правила, которые winws применил при старте,
  // поэтому после записи обход нужно перезапустить — иначе файл сохранён, но не действует.
  const saveList = async () => {
    if (!listName) return
    await applyCommandLine(
      () => window.hub.zapret.writeList(listName, listText),
      zapret.status !== 'stopped',
      t('zapret.list_saved_restarted', { name: listTitle(listName, config.general.language) }),
      t('zapret.list_saved_stopped', { name: listTitle(listName, config.general.language) })
    )
  }

  return (
    <Card>
      <PanelHeader
        icon={<Zap className="h-4 w-4" />}
        title={t('zapret.title')}
        subtitle="Flowseal / zapret-discord-youtube"
        installed={zapret.installed}
        version={zapret.version}
        state={state}
        open={open}
        onToggle={onToggleOpen}
        onApply={applyUpdate}
        onPickVersion={onPickVersion}
        lang={config.general.language}
        t={t}
      />

      {open ? (
        <CardContent className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1">
            <StatusDot tone={statusTone(zapret.status)} />
            <span className="text-sm">{zapret.status === 'running' ? t('common.running') : t('common.stopped')}</span>
            <FolderNote dir={zapret.dir} standard={/(^|\\)components[\\/]zapret-discord-youtube$/i} t={t} />
          </div>

          {!zapret.installed ? (
            /* Компонент не скачан — настроек нет: переключатели и поля
               относятся к файлам на диске, которых пока не существует.
               Скачать можно в любой момент кнопкой в шапке панели. */
            <p className="rounded-md border border-warning/30 bg-warning/5 p-3 text-xs text-muted-foreground">
              {t('components.install_hint')}
            </p>
          ) : (
          <>

          {/* Стратегия: одна кнопка, по щелчку — список, выбираешь нужную.
              Меню рисуем сами и держим его под кнопкой (position: absolute у
              обёртки), а не отдаём в руки выпадающему компоненту: тот сам решал,
              куда ему встать, и при прокрутке раздела уводил список к верху
              экрана — нижние стратегии оказывались за краем и не нажимались. */}
          <Section icon={SECTION_ICONS.strategy} title={t('zapret.strategy')} hint={t('zapret.strategy_hint')}>
            {zapret.strategies.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('zapret.no_strategies')}</p>
            ) : (
              <StrategyPicker
                strategies={zapret.strategies}
                value={zapret.strategy}
                onPick={(name) => {
                  if (name !== zapret.strategy) void applyStrategy(name)
                }}
                label={t('zapret.strategy')}
              />
            )}
          </Section>

          {/* Game Filter */}
          <Section icon={SECTION_ICONS.game} title={t('zapret.game_filter')} hint={t('zapret.game_filter_hint')} tone="soft">
            <Select
              value={zapret.gameMode}
              onValueChange={(value) => {
                void applyCommandLine(
                  () => window.hub.zapret.setGameFilter({ mode: value }),
                  zapret.status !== 'stopped',
                  t('zapret.game_restarted', { mode: value }),
                  t('zapret.game_applied', { mode: value })
                )
              }}
            >
              <SelectTrigger id="game-mode" aria-label={t('zapret.game_filter')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="disabled">{t('zapret.game_mode_disabled')}</SelectItem>
                <SelectItem value="tcp">{t('zapret.game_mode_tcp')}</SelectItem>
                <SelectItem value="udp">{t('zapret.game_mode_udp')}</SelectItem>
                <SelectItem value="all">{t('zapret.game_mode_all')}</SelectItem>
              </SelectContent>
            </Select>

            {zapret.gameMode !== 'disabled' ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="tcp-range" className="text-xs text-muted-foreground">
                    {t('zapret.game_tcp_range')}
                  </Label>
                  {/* Как и поля TG WS: запись по Enter или по уходу фокуса,
                      а не на каждый набранный символ. */}
                  <CommitInput
                    id="tcp-range"
                    value={zapret.gameTcpRange}
                    onCommit={(text) => void action(window.hub.zapret.setGameFilter({ tcp: text }), {})}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="udp-range" className="text-xs text-muted-foreground">
                    {t('zapret.game_udp_range')}
                  </Label>
                  <CommitInput
                    id="udp-range"
                    value={zapret.gameUdpRange}
                    onCommit={(text) => void action(window.hub.zapret.setGameFilter({ udp: text }), {})}
                  />
                </div>
              </div>
            ) : null}
          </Section>


          {/* IPSet */}
          <Section icon={SECTION_ICONS.ipset} title={t('zapret.ipset')} hint={t('zapret.ipset_hint')}>
            <Select
              value={zapret.ipsetMode}
              onValueChange={(value) => {
                void applyCommandLine(
                  () => window.hub.zapret.setIpsetMode(value),
                  zapret.status !== 'stopped',
                  t('zapret.ipset_restarted', { mode: value }),
                  t('zapret.ipset_applied', { mode: value })
                )
              }}
            >
              <SelectTrigger id="ipset-mode" aria-label={t('zapret.ipset')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="loaded">{t('zapret.ipset_loaded')}</SelectItem>
                <SelectItem value="none">{t('zapret.ipset_none')}</SelectItem>
                <SelectItem value="any">{t('zapret.ipset_any')}</SelectItem>
              </SelectContent>
            </Select>
          </Section>

          {/* YouTube WS: режим из service.bat пакета 2.0. Отдельный профиль
              с wssize чинит прогрузку видео на googlevideo ценой скорости;
              выключать его стоит только если сам профиль мешает.
              Пакет 1.x профиля не понимает (нет lua-скриптов): там блок
              прячем, чтобы мёртвый переключатель не сбивал с толку. */}
          {zapret.youtubeWsSupported ? (
          <Section icon={SECTION_ICONS.strategy} title={t('zapret.youtube_ws')} hint={t('zapret.youtube_ws_hint')} tone="soft">
            <Select
              value={zapret.youtubeWs}
              onValueChange={(value) => {
                void applyCommandLine(
                  () => window.hub.zapret.setYoutubeWs(value),
                  zapret.status !== 'stopped',
                  t('zapret.youtube_ws_restarted', { mode: t(`zapret.youtube_ws_${value}`) }),
                  t('zapret.youtube_ws_applied', { mode: t(`zapret.youtube_ws_${value}`) })
                )
              }}
            >
              <SelectTrigger id="youtube-ws" aria-label={t('zapret.youtube_ws')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ws-disorder">{t('zapret.youtube_ws_ws-disorder')}</SelectItem>
                <SelectItem value="ws-disorder2">{t('zapret.youtube_ws_ws-disorder2')}</SelectItem>
                <SelectItem value="ws-fake">{t('zapret.youtube_ws_ws-fake')}</SelectItem>
                <SelectItem value="disabled">{t('zapret.youtube_ws_disabled')}</SelectItem>
              </SelectContent>
            </Select>
          </Section>
          ) : null}

          {/*
            Перезапуск обхода — не мгновенный: сначала обход останавливается,
            потом драйвер отдаёт фильтр, и только затем поднимается winws.
            Без этой строки всё выглядело как зависшая программа: элементы
            погашены, а что происходит — непонятно.
          */}
          {busy ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t('common.restarting')}
            </p>
          ) : null}

          {/* Списки адресов: сначала выбираем файл, потом правим его. */}
          <Section
            icon={SECTION_ICONS.lists}
            title={t('zapret.user_lists')}
            hint={t('zapret.user_lists_hint')}
            tone="soft"
          >
            <Select
              value={listName ?? ''}
              onValueChange={(value) => void openList(value)}
            >
              <SelectTrigger id="list-pick">
                <SelectValue placeholder={t('comp.choose_list')} />
              </SelectTrigger>
              <SelectContent>
                {zapret.lists.map((name) => (
                  <SelectItem key={name} value={name} title={listNote(name, config.general.language)}>
                    <span className="font-mono text-xs">{listTitle(name, config.general.language)}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {listName ? (
              <div className="space-y-2 pt-1">
                {/* Высота одна и та же всегда: список длинный, прокрутка
                    своя, а размер поля человек не настраивает — тянуть за
                    угол незачем, и высота не гуляет от списка к списку. */}
                <TextareaWithFind
                  ref={listField}
                  t={t}
                  value={listText}
                  onChange={(event) => setListText(event.target.value)}
                  spellCheck={false}
                  aria-label={listTitle(listName, config.general.language)}
                  title={`${listTitle(listName, config.general.language)} — ${listNote(listName, config.general.language)}`}
                  className="block h-56 w-full resize-none overflow-y-auto rounded-md border border-input bg-transparent p-3 font-mono text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void saveList()} disabled={busy}>
                    {t('common.save')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setListName(null)}>
                    {t('common.cancel')}
                  </Button>
                </div>
              </div>
            ) : null}
          </Section>

          {/* Служба Windows мешает: winws.exe не стартует второй копией. */}
          {zapret.serviceState && zapret.serviceState !== 'STOPPED' ? (
            <>
              <Separator />
              <div className="space-y-2">
                <p className="text-xs text-warning">{t('zapret.service_conflict')}</p>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() =>
                    void action(window.hub.zapret.removeService(), {
                      success: t('zapret.service_removed')
                    })
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('zapret.service_remove')}
                </Button>
              </div>
            </>
          ) : null}

          <Separator />

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void action(window.hub.shell.openPath('zapret'), {})}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t('common.open_folder')}
            </Button>
            {/* Удаление компонента: спрашивает подтверждение. Переустановки
                здесь нет — выбор версии живёт в настройках. */}
            <Button
              variant="outline"
              size="sm"
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              title={t('comp.remove_hint')}
              onClick={onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('upd.remove')}
            </Button>
          </div>
          </>
          )}
        </CardContent>
      ) : null}
    </Card>
  )
}

// ------------------------------------------------------------------ tgws

function TgwsPanel({
  tgws,
  state,
  open,
  onToggleOpen,
  onRefresh,
  onUpdated,
  onPickVersion,
  onRemove,
  lang,
  t
}: {
  tgws: TgwsState | null
  state: ComponentVersion | null
  open: boolean
  onToggleOpen: () => void
  onRefresh: () => void
  /** Компонент обновился: версии на экране пора переспросить. */
  onUpdated: () => void
  /** Открыть выбор версии вручную. */
  onPickVersion: () => void
  /** Спросить подтверждение и стереть компонент с диска. */
  onRemove: () => void
  lang: Lang
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const action = useAction(t)
  // DC IP правят в режиме редактирования: поле открыто только за кнопкой
  // «Редактировать», и пишет оно в черновик — сохранение по кнопке, а не на
  // каждый набранный символ (раньше каждое нажатие писало конфиг, шлёпало
  // тост «Конфигурация сохранена» и перерисовывало поле под рукой).
  const [dcDraft, setDcDraft] = useState<string | null>(null)

  if (!tgws) return null
  const settings = tgws.settings
  /** Поле в режиме черновика показывает черновик, иначе — что лежит в конфиге. */
  const dcText = dcDraft ?? settings.dcIp.join('\n')

  /** Записать список DC IP из черновика и выйти из режима правки. */
  const saveDc = (): void => {
    const lines = (dcDraft ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    setDcDraft(null)
    update({ dcIp: lines })
  }

  /** Ставит или обновляет компонент; кнопка стоит в шапке панели. */
  const applyUpdate = () => {
    void action(window.hub.updates.apply('tgws'), {
      success: t('upd.download'),
      failure: t('upd.update_failed')
    }).then((result) => {
      if (!result) return
      onRefresh()
      onUpdated()
    })
  }

  const update = (patch: Record<string, unknown>) => {
    void action(window.hub.tgws.saveSettings(patch), { success: t('tgws.config_applied') })
  }

  const link = `https://t.me/proxy?server=${settings.host}&port=${settings.port}&secret=${settings.secret}`
  // tg:// зовёт сам Telegram или любой его форк — кто на него подписан в
  // системе: http-ссылка вела бы в браузер, а прокси нужен приложению.
  const tgLink = `tg://proxy?server=${encodeURIComponent(settings.host)}&port=${settings.port}&secret=${encodeURIComponent(settings.secret)}`

  return (
    <Card>
      <PanelHeader
        icon={<ExternalLink className="h-4 w-4" />}
        title={t('tgws.title')}
        subtitle="Flowseal / tg-ws-proxy"
        installed={tgws.installed}
        version={tgws.version}
        state={state}
        open={open}
        onToggle={onToggleOpen}
        onApply={applyUpdate}
        onPickVersion={onPickVersion}
        lang={lang}
        t={t}
      />

      {open ? (
        <CardContent className="space-y-5 border-t pt-5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <StatusDot tone={statusTone(tgws.status)} />
            <span className="text-sm">{tgws.status === 'running' ? t('common.running') : t('common.stopped')}</span>
            <FolderNote dir={tgws.dir} standard={/(^|\\)components[\\/]tg-ws-proxy$/i} t={t} />
          </div>

          {!tgws.installed ? (
            /* Как и в zapret: компонента нет — и настроек нет, только
               подсказка, а кнопка скачивания живёт в шапке панели. */
            <p className="rounded-md border border-warning/30 bg-warning/5 p-3 text-xs text-muted-foreground">
              {t('components.install_hint')}
            </p>
          ) : (
          <>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="tgws-host">{t('tgws.host')}</Label>
              {/* Адрес и числовые поля пишутся по Enter или по уходу фокуса —
                  не на каждый символ: иначе одна цифра порождала стопку
                  тостов «Конфигурация сохранена». */}
              <CommitInput
                id="tgws-host"
                value={settings.host}
                onCommit={(text) => update({ host: text })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tgws-port">{t('tgws.port')}</Label>
              <CommitInput
                id="tgws-port"
                type="number"
                min={1}
                max={65535}
                numbersOnly
                value={String(settings.port)}
                onCommit={(text) => update({ port: Number(text) })}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tgws-secret">{t('tgws.secret')}</Label>
            <div className="flex gap-2">
              {/* Секрет руками не правят: опечатка в нём ломает прокси молча,
                  и человек не понимает, почему Telegram не подключается.
                  Поле только показывает ключ — меняет его кнопка генерации. */}
              <Input
                id="tgws-secret"
                value={settings.secret}
                className="font-mono"
                readOnly
                title={t('tgws.secret_readonly')}
              />
              <Button
                variant="outline"
                size="icon"
                onClick={() =>
                  update({
                    secret: Array.from(crypto.getRandomValues(new Uint8Array(16)))
                      .map((byte) => byte.toString(16).padStart(2, '0'))
                      .join('')
                  })
                }
                aria-label={t('tgws.generate')}
                title={t('tgws.generate')}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="tgws-dc">{t('tgws.dc_ip')}</Label>
              {dcDraft === null ? (
                <Button variant="outline" size="sm" onClick={() => setDcDraft(settings.dcIp.join('\n'))}>
                  <Pencil className="h-3.5 w-3.5" />
                  {t('common.edit')}
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setDcDraft(null)}>
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" onClick={saveDc}>
                    {t('common.save')}
                  </Button>
                </div>
              )}
            </div>
            {/* Без resize: высота фиксированная, уголок за размер не тянет —
                сами списки адресов уже давно такие же. Вне режима правки
                поле погашено: оно показывает текущее значение, а менять его
                может только «Редактировать». */}
            <TextareaWithFind
              t={t}
              id="tgws-dc"
              value={dcText}
              readOnly={dcDraft === null}
              onChange={(event) => setDcDraft(event.target.value)}
              spellCheck={false}
              className="h-24 w-full resize-none rounded-md border border-input bg-transparent p-3 font-mono text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
          </div>

          <Separator />

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="tgws-buf" className="text-xs text-muted-foreground">
                {t('tgws.buf_kb')}
              </Label>
              <CommitInput
                id="tgws-buf"
                type="number"
                numbersOnly
                value={String(settings.bufKb)}
                onCommit={(text) => update({ bufKb: Number(text) })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tgws-pool" className="text-xs text-muted-foreground">
                {t('tgws.pool_size')}
              </Label>
              <CommitInput
                id="tgws-pool"
                type="number"
                numbersOnly
                value={String(settings.poolSize)}
                onCommit={(text) => update({ poolSize: Number(text) })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tgws-log" className="text-xs text-muted-foreground">
                {t('log.title')} · MB
              </Label>
              <CommitInput
                id="tgws-log"
                type="number"
                numbersOnly
                value={String(settings.logMaxMb)}
                onCommit={(text) => update({ logMaxMb: Number(text) })}
              />
            </div>
          </div>

          <div className="space-y-1">
            <ToggleRow
              label={t('tgws.verbose')}
              checked={settings.verbose}
              onChange={(value) => update({ verbose: value })}
            />
            <ToggleRow
              label={t('tgws.cfproxy')}
              checked={settings.cfproxy}
              onChange={(value) => update({ cfproxy: value })}
            />
            <ToggleRow
              label={t('tgws.force_test_dc')}
              checked={settings.forceTestDc}
              onChange={(value) => update({ forceTestDc: value })}
            />
            <ToggleRow
              label={t('tgws.no_secure')}
              checked={settings.noSecure}
              onChange={(value) => update({ noSecure: value })}
            />
          </div>

          <Separator />

          {/* Ссылка для Telegram: её можно просто скопировать и вставить в настройки. */}
          <div className="space-y-2">
            <Label>{t('tgws.link')}</Label>
            <div className="flex gap-2">
              {/* Клик по строке открывает ссылку в Telegram (или его форке):
                  именно туда она и должна попасть. Кнопка копирования рядом —
                  на случай, когда приложения на этом компьютере нет вовсе. */}
              <Input
                readOnly
                value={link}
                className="cursor-pointer font-mono text-xs"
                title={t('tgws.open_telegram')}
                onClick={() => void window.hub.shell.openUrl(tgLink)}
              />
              <Button
                variant="outline"
                size="icon"
                onClick={() => {
                  void navigator.clipboard.writeText(link)
                  toast({ title: t('tgws.link_copied'), variant: 'success' })
                }}
                aria-label={t('tgws.copy_link')}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('tgws.manual_hint')}</p>
          </div>

          <Separator />

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void action(window.hub.shell.openPath('tgws'), {})}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t('common.open_folder')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              title={t('comp.remove_hint')}
              onClick={onRemove}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('upd.remove')}
            </Button>
          </div>
          </>
          )}
        </CardContent>
      ) : null}
    </Card>
  )
}

/**
 * Поле, которое пишет настройку одним событием — по Enter или по уходу
 * фокуса, — а не на каждый набранный символ.
 *
 * Раньше каждое нажатие писало конфиг и шлёпало тост «Конфигурация
 * сохранена»: чтобы поставить буфер 64 вместо 32, человек получал три тоста
 * (стёр 3, стёр 2, набрал 64), а поле перерисовывалось под рукой. Теперь
 * набор идёт в черновик, конфиг пишется один раз в конце — и тост один.
 *
 * Escape отбрасывает черновик. Мусор (пустая строка, буквы в числовом поле)
 * не пишем: поле просто возвращается к сохранённому значению. Неизменённое
 * значение тоже не пишем — щелчок в поле и обратно не должен слать тосты.
 */
function CommitInput({
  value,
  onCommit,
  numbersOnly = false,
  ...props
}: {
  /** Сохранённое значение — его поле показывает вне правки. */
  value: string
  /** Записать значение: зовётся по Enter или по уходу фокуса. */
  onCommit: (text: string) => void
  /** Числовое поле: пишем только строки из цифр. */
  numbersOnly?: boolean
} & Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'>) {
  // draft === null — правки нет, поле показывает сохранённое значение.
  const [draft, setDraft] = useState<string | null>(null)

  const commit = () => {
    if (draft === null) return
    const text = draft.trim()
    setDraft(null)
    if (text === '' || text === value) return
    if (numbersOnly && !/^\d+$/.test(text)) return
    onCommit(text)
  }

  return (
    <Input
      {...props}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
          // Уводим фокус: правка закончилась, и повторный blur ниже — холостой.
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          setDraft(null)
        }
      }}
    />
  )
}

/** Строка «подпись — тумблер». */
function ToggleRow({
  label,
  checked,
  onChange
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1.5 hover:bg-accent/40">
      <span className="text-sm">{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  )
}

/**
 * Выбор стратегии: кнопка и список под ней.
 *
 * Почему не готовая выпадашка: она открывается там, где решит она, — при
 * прокрутке раздела список уезжал к верху экрана, нижние стратегии оказывались
 * за краем и не нажимались. Здесь список всегда под кнопкой, в своём окне с
 * прокруткой, и закрывается сам — выбором, щелчком мимо или Escape.
 */
function StrategyPicker({
  strategies,
  value,
  onPick,
  label
}: {
  strategies: string[]
  value: string
  onPick: (name: string) => void
  label: string
}) {
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const [cursor, setCursor] = useState(() => Math.max(0, strategies.indexOf(value)))
  const wrap = useRef<HTMLDivElement>(null)

  /**
   * Открыть список — вниз или вверх.
   *
   * Список всегда рисуем у кнопки, но если под кнопкой места меньше, чем нужно
   * списку, он уходил бы за нижний край окна: нижние стратегии оказались бы за
   * краем, и до них не докликнуться. Поэтому в таком случае список растёт
   * вверх. 288 — высота самого длинного списка (max-h-72), плюс запас.
   */
  const openList = () => {
    const box = wrap.current?.getBoundingClientRect()
    const below = window.innerHeight - (box?.bottom ?? 0)
    setDropUp(below < 320)
    setCursor(Math.max(0, strategies.indexOf(value)))
    setOpen(true)
  }

  // Щёлкнули мимо — закрываем. Слушаем нажатие, а не щелчок: иначе список
  // закрывался бы раньше, чем до кнопки внутри него долетала мышь.
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])

  // Стратегии могли пересчитаться (обновился пакет): курсор не должен уехать
  // за пределы списка.
  useEffect(() => {
    setCursor((current) => Math.min(current, strategies.length - 1))
  }, [strategies.length])

  const move = (step: number) => {
    setCursor((current) => {
      const next = Math.min(strategies.length - 1, Math.max(0, current + step))
      return next
    })
  }

  const choose = (index: number) => {
    setOpen(false)
    onPick(strategies[index])
  }

  return (
    <div ref={wrap} className="relative">
      <Button
        id="strategy"
        type="button"
        variant="outline"
        size="sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        className="w-full justify-between font-mono text-xs"
        onClick={() => {
          if (open) setOpen(false)
          else openList()
        }}
        aria-activedescendant={open ? `strategy-option-${cursor}` : undefined}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) openList()
            move(event.key === 'ArrowDown' ? 1 : -1)
          } else if (event.key === 'Enter' || event.key === ' ') {
            // Клавиатура: открыли список, дошли стрелками до нужной стратегии —
            // Enter выбирает её, а не закрывает список, как было бы по
            // обычному поведению кнопки.
            event.preventDefault()
            if (open) choose(cursor)
            else openList()
          } else if (event.key === 'Escape') {
            setOpen(false)
          }
        }}
      >
        <span className="min-w-0 truncate text-left" title={value || strategies[0]}>
          {value || strategies[0]}
        </span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 opacity-60 transition-transform', open && 'rotate-180')} />
      </Button>

      {open ? (
        <div
          role="listbox"
          aria-label={label}
          className={cn(
            'absolute left-0 right-0 z-50 max-h-72 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-md',
            dropUp ? 'bottom-full mb-1' : 'top-full mt-1'
          )}
        >
          {strategies.map((name, index) => {
            const current = name === value
            return (
              <button
                key={name}
                id={`strategy-option-${index}`}
                type="button"
                role="option"
                aria-selected={current}
                data-strategy={name}
                onMouseEnter={() => setCursor(index)}
                onClick={() => choose(index)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left font-mono text-xs transition-colors',
                  index === cursor ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50'
                )}
              >
                {current ? <Check className="h-3 w-3 shrink-0 text-primary" /> : <span className="w-3 shrink-0" />}
                <span className="min-w-0 truncate" title={name}>
                  {name}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
