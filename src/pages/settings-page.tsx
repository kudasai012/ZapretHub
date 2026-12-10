import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react'
import type {
  AppConfig,
  AppUpdateInfo,
  ComponentKey,
  Lang,
  HomeState,
  UpdateInfo
} from '@shared/contract'
import { Button } from '@/components/ui/button'
import { cn, useLastShown } from '@/lib/utils'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import appIcon from '@/assets/icon.png'
import { useAction, useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'
import { VersionPicker, VersionPickButton } from '@/components/version-picker'

/** Репозиторий самой программы — его и показываем в настройках. */
const REPO_URL = 'https://github.com/kudasai012/ZapretHub'

/** Сколько ждать, пока человек прочитает предупреждение. */
const CONFIRM_DELAY_MS = 5000

/**
 * Страница настроек: общие, автозапуск, для опытных, обновления, расположение
 * и сведения о программе.
 */
export function SettingsPage({
  config,
  home,
  onShowRelease,
  onOfferUpdate
}: {
  config: AppConfig
  home: HomeState | null
  onShowRelease: () => void
  /** На GitHub нашлась новая версия: показать её и предложить обновиться. */
  onOfferUpdate: (info: AppUpdateInfo) => void
}) {
  const t = useT(config.general.language)
  const action = useAction(t)
  const [appVersion, setAppVersion] = useState('')
  /** Переустановка: идёт разговор с GitHub и скачивание установщика. */
  const [busyReinstall, setBusyReinstall] = useState(false)
  /** Удаление программы: есть ли деинсталлятор и открыт ли вопрос. */
  const [canUninstall, setCanUninstall] = useState(false)
  const [uninstallWhy, setUninstallWhy] = useState('')
  const [askUninstall, setAskUninstall] = useState(false)
  // секунды, которые осталось ждать: удаление необратимо, кнопка открывается
  // не сразу, чтобы решение не принималось одним щелчком
  const [uninstallLeft, setUninstallLeft] = useState(0)

  useEffect(() => {
    void window.hub.app.version().then(setAppVersion)
  }, [])

  useEffect(() => {
    void window.hub.app.uninstallInfo().then((info) => {
      setCanUninstall(info.path !== '')
      // серая кнопка обязана объяснять себя: «не найден» без подробностей
      // заставляет человека искать поломку там, где её нет
      setUninstallWhy(info.reason || '')
    })
  }, [])

  useEffect(() => {
    if (!askUninstall) {
      setUninstallLeft(0)
      return
    }
    setUninstallLeft(CONFIRM_DELAY_MS / 1000)
    const started = Date.now()
    const timer = setInterval(() => {
      const rest = Math.max(0, CONFIRM_DELAY_MS - (Date.now() - started))
      setUninstallLeft(Math.ceil(rest / 1000))
      if (rest <= 0) clearInterval(timer)
    }, 250)
    return () => clearInterval(timer)
  }, [askUninstall])

  /**
   * Удалить программу.
   *
   * Деинсталлятор запускаем отсоединённо, а программу закрываем чуть позже:
   * так он не задаёт лишний вопрос про запущенную копию. Компоненты,
   * настройки и журналы убирает сам деинсталлятор.
   */
  const uninstall = async () => {
    setAskUninstall(false)
    const result = await window.hub.app.uninstall()
    if (!result.ok) {
      toast({ title: t('common.error'), description: result.reason, variant: 'destructive' })
    }
  }

  const save = (patch: Record<string, unknown>) => void action(window.hub.config.save(patch), {})

  /**
   * Смена языка.
   *
   * Язык — это не только подписи на экране, он уходит и в настройки
   * компонентов, поэтому интерфейс не перерисовываем на месте, а сохраняем
   * выбор и перезапускаем программу: новый процесс сразу прочитает новое
   * значение. Без перезапуска часть надписей осталась бы старой.
   */
  /**
   * Переустановка программы.
   *
   * Если на GitHub уже лежит новая версия, ставить ту же самую незачем:
   * показываем релиз и даём человеку выбрать. Иначе — ставим заново молча,
   * как обновление: программа закроется, поставится и поднимется сама.
   */
  const reinstall = async (): Promise<void> => {
    setBusyReinstall(true)
    try {
      const result = await window.hub.app.reinstall()
      if (result.kind === 'update' && result.info) {
        onOfferUpdate(result.info)
        return
      }
      if (!result.ok) {
        toast({ title: t('set.reinstall_failed'), description: result.message, variant: 'destructive' })
        return
      }
      toast({ title: t('set.reinstall_started'), variant: 'success' })
    } catch (error) {
      toast({
        title: t('set.reinstall_failed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive'
      })
    } finally {
      // Успешный исход сюда обычно не доходит: программу закрывает установщик.
      setBusyReinstall(false)
    }
  }

  const changeLanguage = (value: string) => {
    void (async () => {
      const next = await window.hub.config.save({ general: { language: value as 'ru' | 'en' } })
      const restarting = next.general.language === 'ru' ? 'Перезапуск…' : 'Restarting…'
      toast({ title: t('set.language_restart'), description: restarting, variant: 'success' })
      try {
        await window.hub.app.restart()
      } catch (error) {
        // выбор уже сохранён: если перезапуск не удался, язык применится
        // при следующем запуске, поэтому это предупреждение, а не ошибка
        toast({
          title: t('set.language_restart'),
          description: error instanceof Error ? error.message : String(error),
          variant: 'warning'
        })
      }
    })()
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('set.title')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('set.language')} · {t('set.autostart')}
        </p>
      </header>

      {/* Общие */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('set.general')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="language">{t('set.language')}</Label>
            <Select value={config.general.language} onValueChange={changeLanguage}>
              <SelectTrigger id="language" className="max-w-[220px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ru">Русский</SelectItem>
                <SelectItem value="en">English</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t('set.language_restart')}</p>
          </div>

          <Separator />

          <div className="space-y-1">
            <ToggleRow
              label={t('set.minimize_to_tray')}
              checked={config.general.minimizeToTray}
              onChange={(value) => save({ general: { minimizeToTray: value } })}
            />
            <ToggleRow
              label={t('set.check_on_start')}
              checked={config.general.checkUpdatesOnStart}
              onChange={(value) => save({ general: { checkUpdatesOnStart: value } })}
            />
          </div>

          <Separator />

          {/* Что видно на главной и в шапке: кнопки с миниатюрой элемента.
              Горящая кнопка — показан, погашенная — спрятан. Компонента нет
              на диске — его кнопка серая с крестом и не нажимается: включать
              показ пустого места бессмысленно. На мастер-кнопку «Обход»
              настройка не влияет: она всегда запускает оба. */}
          <div className="space-y-2">
            <p className="text-sm">{t('set.home_show')}</p>
            <div className="flex flex-wrap items-start gap-3">
              <PanelPreviewButton
                label={t('set.home_show_zapret')}
                on={config.general.homeShow.zapret}
                installed={home ? home.zapret.installed : true}
                notInstalledHint={t('common.not_installed')}
                onClick={() => save({ general: { homeShow: { zapret: !config.general.homeShow.zapret } } })}
              />
              <PanelPreviewButton
                label={t('set.home_show_tgws')}
                on={config.general.homeShow.tgws}
                installed={home ? home.tgws.installed : true}
                notInstalledHint={t('common.not_installed')}
                onClick={() => save({ general: { homeShow: { tgws: !config.general.homeShow.tgws } } })}
              />
              {/* Статус компонентов в шапке: карточка ровно в высоту кнопок-
                  превью (72px), с миниатюрой шапки слева и тумблером справа —
                  ряд читается как одна полоса, и пустое место работает. */}
              <div className="flex h-[72px] min-w-[280px] flex-1 items-center gap-3 rounded-lg border border-border bg-muted/20 px-3.5">
                <HeaderGlyph on={config.general.headerComponents} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-sm leading-tight">{t('set.header_components')}</p>
                  <p className="text-xs leading-snug text-muted-foreground">{t('set.header_components_hint')}</p>
                </div>
                <Switch
                  checked={config.general.headerComponents}
                  onCheckedChange={(value) => save({ general: { headerComponents: value } })}
                  aria-label={t('set.header_components')}
                />
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t('set.home_show_hint')}</p>
        </CardContent>
      </Card>

      {/* Автозапуск */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('set.autostart')}</CardTitle>
          <CardDescription className="text-xs">{t('set.autostart_hint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <ToggleRow
              label={t('set.autostart_enable')}
              checked={config.autostart.enabled}
              onChange={(value) => save({ autostart: { enabled: value } })}
            />
            <ToggleRow
              label={t('set.autostart_zapret')}
              checked={config.autostart.startZapret}
              onChange={(value) => save({ autostart: { startZapret: value } })}
            />
            <ToggleRow
              label={t('set.autostart_tgws')}
              checked={config.autostart.startTgws}
              onChange={(value) => save({ autostart: { startTgws: value } })}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="delay">{t('set.autostart_delay')}</Label>
            <Input
              id="delay"
              type="number"
              min={0}
              max={600}
              className="max-w-[140px]"
              value={config.autostart.delaySeconds}
              onChange={(event) => save({ autostart: { delaySeconds: Number(event.target.value) } })}
            />
          </div>
        </CardContent>
      </Card>

      {/* Для опытных */}
      <AdvancedCard
        config={config}
        t={t}
        save={save}
        zapretRunning={!!home?.zapretState && home.zapretState.status !== 'stopped'}
      />

      {/* Обновления */}
      <UpdatesCard home={home} appVersion={appVersion} lang={config.general.language} t={t} action={action} onShowRelease={onShowRelease} />

      {/* О программе — последним: это сведения, а не то, чем пользуются каждый день. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('about.title')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Удаление стоит напротив названия и версии: человек смотрит,
              что за программа стоит, и тут же видит, как её убрать. */}
          <div className="flex flex-wrap items-center gap-3">
            <img
              src={appIcon}
              alt=""
              width={44}
              height={44}
              className="h-11 w-11 shrink-0"
            />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-sm font-semibold">Zapret Hub</p>
              <p className="text-xs text-muted-foreground">
                {t('set.version')}: <span className="text-foreground">{appVersion || '…'}</span>
              </p>
            </div>
            {/* Переустановка рядом с удалением: оба действия — про саму
                программу, а не про обход. Кнопку показываем только
                установленной копии: у запущенной из исходников установщика
                нет, и кнопка бы просто не сработала. */}
            {canUninstall ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 border-warning/40 text-warning hover:bg-warning/10 hover:text-warning"
                disabled={busyReinstall}
                onClick={() => void reinstall()}
                title={t('set.reinstall_hint')}
              >
                <RotateCcw className={busyReinstall ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
                {t('set.reinstall')}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              disabled={!canUninstall}
              onClick={() => setAskUninstall(true)}
              title={canUninstall ? t('set.uninstall_hint') : uninstallWhy || t('set.uninstall_missing')}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('set.uninstall')}
            </Button>
          </div>

          <Separator />

          <div className="space-y-3 text-xs">
            <div className="space-y-0.5">
              <p className="text-muted-foreground">{t('set.author')}</p>
              <p className="text-foreground">kudasai012</p>
            </div>
            <div className="space-y-0.5">
              <p className="text-muted-foreground">{t('set.components_authors')}</p>
              <p className="text-foreground">Flowseal · zapret-discord-youtube</p>
              <p className="text-foreground">Flowseal · tg-ws-proxy</p>
            </div>
          </div>

          {/* Всё, что можно открыть, — в одном ряду: отдельная панель ради
              трёх кнопок занимала место и не говорила ничего нового. */}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void window.hub.shell.openUrl(REPO_URL)}>
              <ExternalLink className="h-3.5 w-3.5" />
              {t('set.open_repo')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void action(window.hub.shell.openPath('components'), {})}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t('set.components_dir')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void action(window.hub.shell.openPath('logs'), {})}
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {t('set.logs_dir')}
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">{t('set.licence')}</p>
        </CardContent>
      </Card>

      {/* Удаление программы: вопрос задаём здесь, а не средствами Windows.
          Деинсталлятор стирает настройки, журналы и скачанные компоненты —
          человек должен это прочитать до того, как нажмёт. */}
      <Dialog open={askUninstall} onOpenChange={setAskUninstall}>
        <DialogContent className="data-[state=closed]:animate-none">
          <DialogHeader>
            <DialogTitle>{t('set.uninstall')}</DialogTitle>
            <DialogDescription className="whitespace-pre-line">
              {t('set.uninstall_confirm')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAskUninstall(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={uninstallLeft > 0}
              onClick={() => void uninstall()}
            >
              {uninstallLeft > 0 ? `${uninstallLeft} ${t('common.sec_short')}` : t('set.uninstall')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Строка «подпись — тумблер». */
/**
 * Кнопка-переключатель с миниатюрой элемента интерфейса внутри.
 *
 * Рисунок показывает, ЧТО появится: панель компонента на главной или полосу
 * стратегий в шапке. Включено — кнопка горит рамкой и подсветкой, выключено —
 * погашена. Название — под кнопкой.
 *
 * Компонент не установлен — кнопка не работает вовсе: серая, с полупрозрачным
 * крестом поверх миниатюры и без реакции на щелчок. Включать показ панели
 * того, чего нет на диске, бессмысленно — на главной всё равно пусто.
 */
function PanelPreviewButton({
  label,
  on,
  installed = true,
  onClick,
  notInstalledHint
}: {
  label: string
  on: boolean
  /** Компонент скачан и на диске. Нет — кнопка гаснет и не нажимается. */
  installed?: boolean
  onClick: () => void
  /** Подсказка на погашенной кнопке: почему она не нажимается. */
  notInstalledHint?: string
}) {
  return (
    <div className="flex w-[128px] flex-col items-center gap-1.5">
      <button
        type="button"
        role="switch"
        aria-checked={installed && on}
        aria-label={label}
        // Не disabled, а aria-disabled + холостой onClick: у disabled-кнопки
        // браузер не показывает подсказку, а серая кнопка обязана объяснять,
        // почему она не нажимается.
        aria-disabled={!installed || undefined}
        onClick={installed ? onClick : undefined}
        title={installed ? undefined : notInstalledHint}
        className={cn(
          'relative h-[72px] w-full rounded-lg border p-1.5 transition-all',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
          !installed
            ? 'cursor-not-allowed border-border bg-muted/30 opacity-40'
            : on
              ? 'border-primary bg-primary/10 shadow-[0_0_0_1px_hsl(var(--primary))]'
              : 'border-border bg-muted/30 opacity-55 hover:opacity-80'
        )}
      >
        <PanelSketch />
        {/* Полупрозрачный крест поверх миниатюры: «этого компонента нет». */}
        {!installed ? (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <X className="h-7 w-7 text-muted-foreground/50" strokeWidth={2.5} />
          </span>
        ) : null}
      </button>
      <span className="text-center text-[11px] leading-tight text-muted-foreground">{label}</span>
    </div>
  )
}

/**
 * Миниатюра шапки окна: полоса с парой кнопок компонентов. На выключенном
 * тумблере кнопки в ней гаснут — карточка показывает, что именно пропадёт.
 */
function HeaderGlyph({ on }: { on: boolean }) {
  return (
    <div
      aria-hidden
      className="flex h-8 w-[52px] shrink-0 items-center gap-1 rounded-md border border-border/60 bg-background px-1.5"
    >
      <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', on ? 'bg-success' : 'bg-muted-foreground/25')} />
      <span className={cn('h-2 w-4 shrink-0 rounded-sm transition-colors', on ? 'bg-primary/50' : 'bg-muted-foreground/15')} />
      <span className={cn('h-2 w-4 shrink-0 rounded-sm transition-colors', on ? 'bg-primary/50' : 'bg-muted-foreground/15')} />
    </div>
  )
}

/** Миниатюра панели компонента: шапка со статусом, пара строк, кнопки. */
function PanelSketch() {
  return (
    <div className="flex h-full w-full flex-col gap-1 rounded-sm border border-border/60 bg-background p-1.5">
      <div className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 rounded-full bg-success" />
        <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
        <span className="ml-auto h-1.5 w-3 rounded-full bg-muted-foreground/25" />
      </div>
      <div className="h-1 w-3/4 rounded-full bg-muted-foreground/20" />
      <div className="h-1 w-1/2 rounded-full bg-muted-foreground/20" />
      <div className="mt-auto flex gap-1">
        <span className="h-2 w-7 rounded-sm bg-primary/50" />
        <span className="h-2 w-5 rounded-sm bg-muted-foreground/25" />
      </div>
    </div>
  )
}


function ToggleRow({
  label,
  checked,
  onChange,
  onSwitch
}: {
  label: string
  checked: boolean
  onChange?: (value: boolean) => void
  /**
   * Обработчик, который НЕЛЬЗЯ дублировать (подтверждение, вопрос): строка
   * перестаёт быть <label> — Radix продублировал бы клик по подписи, и два
   * вызова подряд читались бы как «включить и сразу выключить».
   */
  onSwitch?: (value: boolean) => void
}) {
  const fire = onSwitch ?? onChange ?? (() => {})
  const body = (
    <>
      <span className="text-sm">{label}</span>
      <Switch checked={checked} onCheckedChange={fire} />
    </>
  )
  // С onSwitch строка — div: label дал бы щелчку по подписи дёрнуть тумблер
  // второй раз, и одно движение мыши превратилось бы в два вопроса.
  if (onSwitch) {
    return (
      <div
        role="button"
        tabIndex={-1}
        onClick={(event) => {
          // клик по самому тумблеру уже обработан его onCheckedChange
          if ((event.target as HTMLElement).closest('button[role="switch"]')) return
          fire(!checked)
        }}
        className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1.5 hover:bg-accent/40"
      >
        {body}
      </div>
    )
  }
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-1 py-1.5 hover:bg-accent/40">
      {body}
    </label>
  )
}

type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * Настройки для опытных: правка целей диагностики.
 *
 * Включение спрашивает подтверждение с задержкой: ошибка в списке сайтов
 * делает рабочую стратегию нерабочей на бумаге, и разбираться в этом потом
 * дольше, чем прочитать предупреждение.
 */
function AdvancedCard({
  config,
  t,
  save,
  zapretRunning
}: {
  config: AppConfig
  t: Translate
  save: (patch: Record<string, unknown>) => void
  /** Работает ли обход zapret: выключение своей стратегии перезапускает его. */
  zapretRunning: boolean
}) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  // Подтверждения своей стратегии: включение (она для опытных) и выключение,
  // когда она работает текущей — обход уйдёт на general.bat.
  const [askCustomOn, setAskCustomOn] = useState(false)
  const [askCustomOff, setAskCustomOff] = useState(false)
  // секунды, которые осталось ждать: раньше на кнопке просто висело «5 с», и
  // непонятно было, идёт отсчёт или программа зависла
  const [left, setLeft] = useState(0)

  useEffect(() => {
    if (!confirmOpen) {
      setLeft(0)
      return
    }
    setLeft(CONFIRM_DELAY_MS / 1000)
    const started = Date.now()
    // четверть секунды: цифра меняется на каждой секунде, но без заметного
    // отставания от настоящего времени
    const timer = setInterval(() => {
      const rest = Math.max(0, CONFIRM_DELAY_MS - (Date.now() - started))
      setLeft(Math.ceil(rest / 1000))
      if (rest <= 0) clearInterval(timer)
    }, 250)
    return () => clearInterval(timer)
  }, [confirmOpen])

  const waited = left === 0

  const confirm = () => {
    save({ zapret: { editTargets: true } })
    setConfirmOpen(false)
    toast({ title: t('diag.targets_unlocked'), variant: 'success' })
  }

  return (
    <>
      <Card>
        <CardHeader>
          {/* Иконка предупреждения: правка целей искажает результат прогона,
              и это должно бросаться в глаза до прочтения заголовка. */}
          <CardTitle className="flex items-center gap-2 text-sm">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" />
            {t('diag.targets_confirm_title')}
          </CardTitle>
          <CardDescription className="text-xs">{t('diag.targets_title')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <ToggleRow
            label={t('diag.targets_unlock')}
            checked={config.zapret.editTargets}
            onChange={(value) => {
              if (value) setConfirmOpen(true)
              else save({ zapret: { editTargets: false } })
            }}
          />
          <p className="text-xs text-muted-foreground">{t('diag.targets_unlock_hint')}</p>
          <Separator />
          <ToggleRow
            label={t('set.custom_bat')}
            checked={config.zapret.customBat}
            onSwitch={() => {
              // Оба направления — с подтверждением: включение открывает
              // доступ к команде запуска (раздел и так помечен «для
              // опытных»), а выключение работающей своей стратегии
              // переключает обход на general.bat — об этом надо сказать до,
              // а не после. Сам тумблер не двигается: конфиг меняется только
              // по «Продолжить» в диалоге, и checked всегда с ним согласован.
              // Смотрим по конфигу, а не по событию: Radix зовёт обработчик
              // со своим «желаемым» значением, а оно после отмены диалога
              // расходится с настоящим.
              if (!config.zapret.customBat) setAskCustomOn(true)
              else if (config.zapret.strategy === 'custom.bat') setAskCustomOff(true)
              else save({ zapret: { customBat: false } })
            }}
          />
          <p className="text-xs text-muted-foreground">{t('set.custom_bat_hint')}</p>
        </CardContent>
      </Card>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        {/* Закрытие — мгновенное, без анимации ухода. С анимацией окно еще
            четверть секунды висело на экране после «Отмены», и казалось, что
            отмена не сработала, а потом всплыло какое-то окно. */}
        <DialogContent className="data-[state=closed]:animate-none">
          <DialogHeader>
            <DialogTitle>{t('diag.targets_confirm_title')}</DialogTitle>
            <DialogDescription className="whitespace-pre-line">
              {t('diag.targets_confirm_body')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={confirm} disabled={!waited}>
              {waited ? t('common.continue') : `${left} ${t('common.sec_short')}`}
            </Button>
          </DialogFooter>
          {/* Сколько ждать, видно на самой кнопке: «5 с» меняется на «Продолжить».
              Отдельной строкой про это писать не нужно — она только шумит. */}
        </DialogContent>
      </Dialog>

      {/* Своя стратегия: включение — только с подтверждением. */}
      <Dialog open={askCustomOn} onOpenChange={setAskCustomOn}>
        <DialogContent className="data-[state=closed]:animate-none">
          <DialogHeader>
            <DialogTitle>{t('set.custom_confirm_title')}</DialogTitle>
            <DialogDescription className="whitespace-pre-line">
              {t('set.custom_confirm_body')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAskCustomOn(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => {
                save({ zapret: { customBat: true } })
                setAskCustomOn(false)
              }}
            >
              {t('common.continue')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* …и выключение тоже, когда она текущая: обход уйдёт на general.bat,
          и человек должен это знать заранее. Одним сохранением: обе правки
          ложатся в конфиг вместе, и компоненты сразу показывают general.bat. */}
      <Dialog open={askCustomOff} onOpenChange={setAskCustomOff}>
        <DialogContent className="data-[state=closed]:animate-none">
          <DialogHeader>
            <DialogTitle>{t('set.custom_off_title')}</DialogTitle>
            <DialogDescription className="whitespace-pre-line">
              {t('set.custom_off_body')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAskCustomOff(false)}>
              {t('common.cancel')}
            </Button>
            {/* Одним сохранением: обе правки ложатся в конфиг вместе, и
                компоненты сразу показывают general.bat. А если обход
                работал — перезапускаем: иначе winws продолжил бы со своей
                стратегией, хотя диалог обещал переход на general.bat, и на
                экране с работающим обходом сошлись бы разные имена. */}
            <Button
              onClick={() => {
                void (async () => {
                  await save({ zapret: { customBat: false, strategy: 'general.bat' } })
                  setAskCustomOff(false)
                  if (zapretRunning) {
                    // Одна команда вместо stop+start: остановка дождётся
                    // свободного фильтра, и запуск не упрётся в прежнюю копию.
                    await window.hub.process.restart('zapret')
                  }
                })()
              }}
            >
              {t('common.continue')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * Обновления: версия каждого компонента и кнопка «Проверить» рядом с ней.
 *
 * Ни интервала, ни прокси здесь нет намеренно: проверка по умолчанию и так
 * сама по себе, а ручная — это одна кнопка. Если вышла новая версия,
 * программа спрашивает, качать ли; если всё свежее, говорит об этом.
 */
function UpdatesCard({
  home,
  appVersion,
  lang,
  t,
  action,
  onShowRelease
}: {
  home: HomeState | null
  appVersion: string
  lang: Lang
  t: Translate
  action: ReturnType<typeof useAction>
  onShowRelease: () => void
}) {
  const [offer, setOffer] = useState<{ key: ComponentKey; info: UpdateInfo } | null>(null)
  // Какой компонент сейчас выбирает версию: окно одно на оба.
  const [pickerKey, setPickerKey] = useState<ComponentKey | null>(null)
  // Какой компонент спрашивает «удалить или переустановить»: окно одно.
  const [removeKey, setRemoveKey] = useState<ComponentKey | null>(null)
  // Оба окна гаснут с анимацией, когда состояние уже null: содержимое
  // рисуем по последнему показанному, иначе заголовок исчезал первым.
  const shownOffer = useLastShown(offer)
  const shownRemove = useLastShown(removeKey)
  const [removeBusy, setRemoveBusy] = useState(false)

  /** Удалить компонент с диска: папка стирается, обход гаснет, панель прячется. */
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
      if (result.ok) setRemoveKey(null)
    } finally {
      setRemoveBusy(false)
    }
  }

  const checkComponent = async (key: ComponentKey) => {
    const value = await action(window.hub.updates.check(true), {})
    if (!value) return
    const info = value.checked.find((item) => item.key === key)
    if (info) setOffer({ key, info })
    else toast({ title: t('upd.actual'), variant: 'success' })
  }

  const checkApp = async () => {
    const value = await action(window.hub.appUpdate.check(true), {})
    if (!value) return
    if (value.available && value.info) onShowRelease()
    else toast({ title: t('upd.actual'), variant: 'success' })
  }

  const download = () => {
    if (!offer) return
    void action(window.hub.updates.apply(offer.key), {
      success: t('upd.download'),
      failure: t('upd.update_failed')
    })
    setOffer(null)
  }

  const versions: { key: ComponentKey; name: string; version: string; installed: boolean }[] = [
    { key: 'zapret', name: 'zapret-discord-youtube', version: home?.zapret.version ?? '—', installed: home?.zapretState.installed ?? false },
    { key: 'tgws', name: 'tg-ws-proxy', version: home?.tgws.version ?? '—', installed: home?.tgwsState.installed ?? false }
  ]

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('upd.title')}</CardTitle>
          <CardDescription className="text-xs">{t('upd.network_hint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Тумблера «проверять обновления» здесь нет намеренно: он был и
              здесь, и в общих настройках, и включали его в двух местах,
              а работал только один. Проверка при запуске включается в общих
              настройках — там, где и остальные привычки программы. */}

          <div className="space-y-2">
            {versions.map((item) => (
              <div key={item.key} className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{item.name}</p>
                  <p className="text-xs text-muted-foreground">{item.version}</p>
                </div>
                {/* Выбор версии вручную — слева от «Проверить»: сначала
                    человек решает, какая версия нужна, потом проверяет. */}
                <VersionPickButton lang={lang} onClick={() => setPickerKey(item.key)} />
                <Button size="sm" variant="outline" onClick={() => void checkComponent(item.key)}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('upd.check_one')}
                </Button>
                {/* Удаление/переустановка компонента: вопрос с выбором,
                    переустановка уходит в выбор версии. Кнопка есть только у
                    скачанного: «удалить то, чего нет» — не команда, а ложь,
                    и окно с угрозой «папка будет стёрта» пугало бы зря. */}
                {item.installed ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    title={t('upd.remove_hint')}
                    onClick={() => setRemoveKey(item.key)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('upd.remove')}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>

          <Separator />

          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm">Zapret Hub</p>
              <p className="text-xs text-muted-foreground">{appVersion || '…'}</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => void checkApp()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('upd.check_one')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog open={offer !== null} onOpenChange={(open) => !open && setOffer(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {shownOffer ? t('upd.new_version_title', { version: shownOffer.info.latest }) : ''}
            </DialogTitle>
            <DialogDescription>
              {shownOffer
                ? t('upd.new_version_body', {
                    current: versions.find((item) => item.key === shownOffer.key)?.version ?? ''
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOffer(null)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={download}>
              <Download className="h-3.5 w-3.5" />
              {t('upd.download')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <VersionPicker
        open={pickerKey !== null}
        onOpenChange={(open) => !open && setPickerKey(null)}
        componentKey={pickerKey ?? 'zapret'}
        name={pickerKey === 'tgws' ? 'tg-ws-proxy' : 'zapret-discord-youtube'}
        current={versions.find((item) => item.key === pickerKey)?.version ?? ''}
        lang={lang}
        onInstalled={() => undefined}
      />

      {/* «Удалить или переустановить?»: удаление стирает компонент с диска,
          переустановка открывает выбор версии — какая именно нужна, решает
          человек, а не программа. */}
      <Dialog open={removeKey !== null} onOpenChange={(open) => !open && setRemoveKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {shownRemove
                ? t('upd.remove_title', { name: shownRemove === 'tgws' ? 'tg-ws-proxy' : 'zapret-discord-youtube' })
                : ''}
            </DialogTitle>
            <DialogDescription className="text-xs">{t('upd.remove_body')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveKey(null)}>
              {t('common.cancel')}
            </Button>
            {/* Переустановка — это выбор версии: вопрос закрываем, а окно
                версий открываем следующим кадром. Пока оно не встало, держим
                этот вопрос на экране (removeKey живёт до тех пор) — иначе в
                jsdom первое окно исчезало, а второе не появлялось. */}
            <Button
              variant="outline"
              onClick={() => {
                const key = removeKey
                setPickerKey(key)
                setTimeout(() => setRemoveKey(null), 0)
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('upd.reinstall_pick')}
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
    </>
  )
}
