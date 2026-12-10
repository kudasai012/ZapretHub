import { memo, useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  Loader2,
  Play,
  RotateCcw,
  ScrollText,
  Stethoscope,
  Wrench,
  X
} from 'lucide-react'
import type { AppConfig, DiagnosticsTargetResult, SysCheck } from '@shared/contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Mark, TargetDialog, type Translate } from '@/components/target-details'
import { StatusDot } from '@/components/status-dot'
import { TextareaWithFind } from '@/components/find-bar'
import { cn, formatMs } from '@/lib/utils'
import { scoreStrategy, targetOk } from '@shared/scoring'
import { SLOW_ANSWER_MS, segmentsOf } from '@/lib/probe'
import { useAction, useDiagnostics, useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'

/**
 * Порог «быстрого ответа», миллисекунды.
 *
 * Им же рисуется цвет отрезка графика, и он же назван в подписи: одно число
 * на всё, чтобы подпись не расходилась с картинкой.
 */
/**
 * Провайдеры зашифрованного DNS.
 *
 * В главный процесс уходит только id: адрес знает он один, чтобы список не
 * разошёлся между окнами.
 */
const DOH_CHOICES: { id: string; name: string }[] = [
  { id: 'cloudflare', name: 'Cloudflare' },
  { id: 'google', name: 'Google' },
  { id: 'adguard', name: 'AdGuard DNS' }
]


/** Состояние одного отрезка графика. */

/**
 * Страница диагностики.
 *
 * Прогоняет стратегии по очереди: поднимает winws с очередной стратегией,
 * проверяет каждый сайт из списка, гасит winws. Текущая стратегия
 * восстанавливается в конце — прогон ничего не ломает.
 *
 * Стратегия показана строкой, а не карточкой: по одной в ряд, и в строке всё
 * важное — место в рейтинге, итог одной фразой и полоска из отрезков, где
 * каждый отрезок — одна проверка. Подробности раскрываются кнопкой, чтобы
 * результат можно было убрать с глаз, когда он уже прочитан.
 */
export function DiagnosticsPage({
  config,
  zapret,
  run
}: {
  config: AppConfig
  zapret: { installed: boolean; strategies: string[]; strategy: string; status: string } | null
  run: ReturnType<typeof useDiagnostics>
}) {
  const t = useT(config.general.language)
  const action = useAction(t)

  /**
   * Выбор стратегии из диагностики («Выбрать» у лучшей и в строке).
   *
   * Пишет конфиг И перезапускает работающий обход: голый setStrategy менял
   * только надпись, а winws продолжал со старой стратегией — на экране
   * было одно имя, работало другое. В Компонентах перезапуск был всегда,
   * здесь делаем так же, чтобы имя нигде не расходилось с работающим
   * обходом.
   */
  const chooseStrategy = (name: string) => {
    void action(
      (async () => {
        await window.hub.zapret.setStrategy(name)
        // Перезапуск нужен при любом живом статусе: и «работает», и
        // «запускается» — иначе поднимающийся winws останется со старой
        // стратегией. Перезапуск одной командой: остановка дождётся
        // свободного фильтра, и запуск пойдёт только после неё — иначе
        // «фильтр занят прежней копией winws».
        if (zapret && zapret.status !== 'stopped') {
          const restarted = await window.hub.process.restart('zapret')
          // «запуск остановлен» — это не поломка, а чужой «стоп» посреди
          // перезапуска: человек сам всё выключил, ошибкой это не встречаем.
          if (!restarted.ok && !/остановлен/.test(restarted.reason)) {
            throw new Error(restarted.reason || 'restart failed')
          }
        }
      })(),
      { success: t('diag.chosen', { name }) }
    )
  }
  // Прогон идёт в главном процессе и переживает переходы между разделами:
  // состояние приходит событиями, а не живёт в памяти этой страницы. Ушёл с
  // раздела и вернулся — прогон на месте, и второй раз его не запустить.
  const { results, busy, strategy: running, done, total, merge, generation, doneMark, offerGeneration, setOfferGeneration } = run
  const [targets, setTargets] = useState<string[]>([])
  // Режим правки целей: включается кнопкой «Редактировать», а не сам по себе
  // от тумблера в настройках. Тумблер только разрешает кнопку. Так поле нельзя
  // испортить случайным щелчком: по умолчанию оно только для чтения.
  const [editingTargets, setEditingTargets] = useState(false)
  // Причина, по которой сохранение отказалось принять список: показываем
  // прямо у поля, иначе тост съезжает за край, а поле уже заперлось.
  const [targetsError, setTargetsError] = useState<string | null>(null)
  const canEdit = config.zapret.editTargets
  const isEditing = canEdit && editingTargets
  // Проверка с главной идёт прямо сейчас: она подняла winws, и наши прогоны
  // в это время померили бы чужую стратегию. Кнопки гасим, как гаснет и
  // проверка на главной, пока идёт прогон здесь.
  const [probeBusy, setProbeBusy] = useState(false)
  // выбранные для прогона стратегии: пустой набор = гоняем все
  const [selected, setSelected] = useState<string[]>([])
  // у каких стратегий раскрыт журнал проверки
  const [opened, setOpened] = useState<string[]>([])
  // Панель лучшей стратегии человек может закрыть совсем: итог прогона всё
  // равно виден в рейтинге ниже, а панель занимает место. Запоминаем, какую
  // панель закрыли: новый прогон с другим победителем откроет её снова.
  // Скрытие по имени не годится: тот же набор прогоняют дважды, и вторая
  // панель того же победителя была бы уже закрыта. Поэтому запоминаем
  // момент скрытия, а панель относится к результатам, которые старше.
  const [dismissedGeneration, setDismissedGeneration] = useState(-1)
  // Диалог «применить лучшую стратегию?»: открыт ли сейчас. «По какому
  // прогону уже спрашивали» живёт в хуке — переживает переходы по разделам.
  const [offerOpen, setOfferOpen] = useState(false)

  useEffect(() => {
    let alive = true
    void window.hub.diagnostics.targets().then((value) => {
      if (alive) setTargets(value)
    })
    return () => {
      alive = false
    }
  }, [])

  // Тумблер в настройках выключили посреди правки — правка закрывается сама,
  // несохранённое отбрасываем: иначе поле осталось бы открытым без разрешения.
  useEffect(() => {
    if (!canEdit && editingTargets) {
      setEditingTargets(false)
      void window.hub.diagnostics.targets().then(setTargets)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit])

  // Проверка началась (здесь или с главной) — правка целей закрывается:
  // менять мишени посреди замеров нельзя, иначе половина прогона меряла одни
  // адреса, половина — другие, и итог врёт.
  useEffect(() => {
    if ((busy || probeBusy) && editingTargets) {
      setTargetsError(null)
      setEditingTargets(false)
      void window.hub.diagnostics.targets().then(setTargets)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, probeBusy])

  useEffect(() => {
    let alive = true
    void window.hub.diagnostics.probeStatus().then((value) => {
      if (alive) setProbeBusy(value.busy)
    })
    const onBusy = () => setProbeBusy(true)
    const onDone = () => setProbeBusy(false)
    window.addEventListener('probe:busy', onBusy)
    window.addEventListener('probe:done', onDone)
    return () => {
      alive = false
      window.removeEventListener('probe:busy', onBusy)
      window.removeEventListener('probe:done', onDone)
    }
  }, [])

  const testOne = useCallback(
    async (strategy: string) => {
      // Одна стратегия проверяется той же очередью, что и весь набор: строка
      // из одного элемента. И перезапуск обхода, и возврат прежней стратегии,
      // и рассылка результатов остаются одними и теми же.
      await action(window.hub.diagnostics.runQueue([strategy]), {})
    },
    [action]
  )

  /**
   * Прогон выбранных стратегий по очереди.
   *
   * Каждую стратегию проверяем отдельным вызовом: главный процесс поднимает
   * winws, мерит сайты и гасит его, и так для каждой. Между стратегиями
   * прежняя настройка возвращается на место, поэтому прогон ничего не ломает.
   */
  const testSelected = async () => {
    const queue = selected.length > 0 ? selected : zapret?.strategies ?? []
    if (queue.length === 0) return
    const value = await action(window.hub.diagnostics.runQueue(queue), {})
    // «Занято» — это и проверка с главной: она подняла winws, и прогон
    // набора сейчас сбил бы её. Обеим сторонам говорим одно и то же.
    if (value?.busy) {
      toast({ title: t('home.probe_sweep_busy'), variant: 'warning' })
      return
    }
    if (!value) return
    // Победителя прогон не применяет: о нём скажет диалог «применить лучшую?»,
    // который всплывёт по событию конца прогона.
  }

  /** Переключает стратегию в наборе для прогона. */
  const toggleSelected = useCallback((name: string) => {
    setSelected((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))
  }, [])

  /** Все стратегии сразу: и выбрать, и снять выбор. */
  const toggleAll = () => {
    const all = zapret?.strategies ?? []
    setSelected((prev) => (prev.length === all.length ? [] : [...all]))
  }

  /** Раскрыть или убрать подробности по стратегии. */
  const toggleDetails = useCallback((name: string) => {
    setOpened((prev) => (prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name]))
  }, [])

  /**
   * Порядок стратегии в рейтинге: меньше — лучше.
   *
   * Сначала доля открывшихся сайтов, потом их количество, потом скорость
   * ответа: при равном счёте работает та, что отвечает быстрее.
   */
  /**
   * Среднее время ответа: им разводим стратегии с одинаковым счётом.
   *
   * Подсчёт открывшихся сайтов — общий с главным процессом (@shared/scoring),
   * иначе экран и выбор победителя разошлись бы.
   */
  const averageMs = (list: DiagnosticsTargetResult[] | undefined): number => {
    const value = scoreStrategy(list)
    return value.avgMs > 0 ? value.avgMs : Number.MAX_SAFE_INTEGER
  }

  /* Правка выключена, а человек щёлкает в поле: молчать нельзя — непонятно,
     почему текст не меняется. Объясняем, где включить, и не чаще раза в
     несколько секунд, чтобы два события одного щелчка не дали два сообщения. */
  const lockedHintAt = useRef(0)
  const warnLocked = () => {
    // Разрешение есть, но поле в режиме просмотра — это не «заперто», молчим:
    // вход в правку — кнопка «Редактировать», она на экране.
    if (canEdit) return
    const now = Date.now()
    if (now - lockedHintAt.current < 6000) return
    lockedHintAt.current = now
    toast({
      title: t('diag.targets_locked_toast'),
      description: t('diag.targets_locked_toast_hint'),
      variant: 'warning'
    })
  }

  // Победитель считается до раннего выхода по zapret: он нужен эффекту
  // ниже, а хуки обязаны стоять выше любого условного возврата.
  const tested = Object.keys(results)
  const best = tested
    .map((name) => ({ name, ...scoreStrategy(results[name]) }))
    .sort((a, b) => b.percent - a.percent || b.ok - a.ok)[0]
  const bestMs = best ? averageMs(results[best.name]) : 0

  /**
   * Прогон закончился сам (не остановлен) и нашёл лучшую стратегию —
   * спрашиваем, применить ли её. Само не применяется: смена стратегии
   * перезапускает работающий обход, а такое — только с ведома человека.
   * Спрашиваем один раз за прогон: «Позже» запоминается номером поколения.
   */
  useEffect(() => {
    if (!doneMark.winner || doneMark.generation === 0) return
    if (offerGeneration === doneMark.generation) return
    if (!best || best.percent <= 0) return
    if (zapret?.strategy === best.name) return
    setOfferGeneration(doneMark.generation)
    setOfferOpen(true)
  }, [doneMark, offerGeneration, best, zapret])

  if (!zapret) return null

  /**
   * Рейтинг стратегий: сначала те, что открыли больше сайтов, при равенстве —
   * те, что ответили быстрее. Непроверенные уходят в конец.
   */
  const ranked = [...zapret.strategies].sort((a, b) => {
    const left = results[a]
    const right = results[b]
    if (!left && !right) return zapret.strategies.indexOf(a) - zapret.strategies.indexOf(b)
    if (!left) return 1
    if (!right) return -1
    const sa = scoreStrategy(left)
    const sb = scoreStrategy(right)
    if (sb.percent !== sa.percent) return sb.percent - sa.percent
    if (sb.ok !== sa.ok) return sb.ok - sa.ok
    return averageMs(left) - averageMs(right)
  })

  // Панель относится к поколению результатов: скрыли её — следующий прогон
  // (даже с тем же победителем) покажет её снова.
  const bestDismissed = dismissedGeneration === generation && generation > 0

  return (
    // Провайдер тултипов здесь, а не в общем корне: страницу рисуют и без
    // него (стенды), а тултипы строк без провайдера не живут.
    <TooltipProvider delayDuration={200}>
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t('diag.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('diag.subtitle')}</p>
      </header>

      {!zapret.installed ? (
        <Card>
          <CardContent className="p-5">
            <p className="text-sm text-warning">{t('diag.not_installed')}</p>
          </CardContent>
        </Card>
      ) : null}

      {/* Итог прогона: одна карточка, которую понимают без чтения таблицы. */}
      {best && best.percent > 0 && !bestDismissed ? (
        <Card className="relative">
          {/* Крестик убирает панель целиком: дальше о победителе напоминает
              первая строка рейтинга. */}
          <button
            type="button"
            onClick={() => setDismissedGeneration(generation)}
            aria-label={t('diag.best_hide')}
            title={t('diag.best_hide')}
            className="absolute right-2 top-2 rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
          <CardContent className="flex flex-wrap items-center gap-4 p-5">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-muted-foreground">{t('diag.best_choice')}</p>
              <p className="break-all text-lg font-semibold">{best.name}</p>
              <p className="text-sm text-muted-foreground">
                {t('diag.best_toast', { name: best.name, percent: best.percent })}
              </p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <Badge variant="success">{best.percent}%</Badge>
              <span className="text-xs text-muted-foreground">
                {Number.isFinite(bestMs) ? t('diag.best_card_ms', { ms: formatMs(Math.round(bestMs)) }) : ''}
              </span>
            </div>
            {zapret.strategy === best.name ? (
              <Badge variant="muted">{t('diag.best_card_note')}</Badge>
            ) : (
              <Button size="sm" onClick={() => chooseStrategy(best.name)}>
                {t('diag.choose')}
              </Button>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Конец прогона: предложение применить лучшую стратегию. Диалог, а не
          тост: тост мелькает и пропадает, а решение тут — с последствиями
          (перезапуск обхода), пусть дождётся ответа. */}
      {best ? (
        <Dialog open={offerOpen} onOpenChange={setOfferOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('diag.offer_title')}</DialogTitle>
              <DialogDescription className="break-all">
                {Number.isFinite(bestMs)
                  ? t('diag.offer_body', {
                      name: best.name,
                      percent: best.percent,
                      ms: formatMs(Math.round(bestMs))
                    })
                  : t('diag.offer_body_noms', { name: best.name, percent: best.percent })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setOfferOpen(false)}>
                {t('diag.offer_later')}
              </Button>
              <Button
                onClick={() => {
                  setOfferOpen(false)
                  chooseStrategy(best.name)
                }}
              >
                {t('common.apply')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      <SystemCard t={t} />

      {/* Цели проверки */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('diag.targets_title')}</CardTitle>
          <CardDescription className="text-xs">{t('diag.targets_hint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {canEdit ? (
            <Badge variant="success" className="gap-1.5">
              <Check className="h-3 w-3" />
              {t('diag.targets_unlocked')}
            </Badge>
          ) : null}

          {/* Размер поля не меняется: ручка для протяжки только мешала —
              список длинный, и поле растягивали вместо того, чтобы прокрутить. */}
          <TextareaWithFind
            t={t}
            value={targets.join('\n')}
            onChange={(event) => setTargets(event.target.value.split('\n'))}
            onFocus={warnLocked}
            onClick={warnLocked}
            readOnly={!isEditing}
            spellCheck={false}
            aria-readonly={!canEdit}
            className={cn(
              'h-40 w-full resize-none overflow-y-auto rounded-md border border-input bg-background p-3 font-mono text-xs text-foreground shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              !isEditing && 'cursor-not-allowed bg-muted/30 text-muted-foreground'
            )}
          />

          <p className="text-xs text-muted-foreground">
            {isEditing ? t('diag.targets_unlock_hint') : t('diag.targets_locked')}
            {targetsError && <p className="text-xs text-destructive">{targetsError}</p>}
          </p>

          <div className="flex flex-wrap gap-2">
            {canEdit && !isEditing ? (
              // «Редактировать» — единственный вход в правку. Без неё поле
              // только для чтения: случайный щелчок не портит цели.
              <Button
                size="sm"
                variant="outline"
                disabled={busy || probeBusy}
                title={busy || probeBusy ? t('diag.targets_busy') : undefined}
                onClick={() => {
                  setTargetsError(null)
                  setEditingTargets(true)
                }}
              >
                {t('diag.targets_edit')}
              </Button>
            ) : null}
            {isEditing ? (
              <>
                <Button
                  size="sm"
                  onClick={() =>
                    void window.hub.diagnostics.saveTargets(targets).then((value) => {
                      // ok:false — не сохранили: правка остаётся, причина видна
                      // под полем и тостом; выходить из правки нельзя, иначе
                      // черновик потеряется без объяснения.
                      if (!value.ok) {
                        setTargetsError(value.reason)
                        toast({
                          title: t('common.failed'),
                          description: value.reason,
                          variant: 'destructive'
                        })
                        return
                      }
                      setTargetsError(null)
                      setTargets(value.targets)
                      setEditingTargets(false)
                      toast({
                        title: t('diag.targets_saved'),
                        description: t('diag.targets_saved_hint'),
                        variant: 'success'
                      })
                    })
                  }
                >
                  {t('common.save')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setTargetsError(null)
                    setEditingTargets(false)
                    void window.hub.diagnostics.targets().then(setTargets)
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void action(window.hub.diagnostics.probeAll(), {}).then((value) => {
                  if (!value) return
                  merge(t('diag.probe'), value.results)
                  toast({
                    title: value.anyOk ? t('diag.ok') : t('diag.no_targets'),
                    variant: value.anyOk ? 'success' : 'warning'
                  })
                })
              }
            >
              <Play className="h-3.5 w-3.5" />
              {t('diag.probe')}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Стратегии */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-muted-foreground">{t('diag.strategies')}</h2>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t('diag.tested_count', { count: tested.length })}
            </span>
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={toggleAll}>
              {selected.length === zapret.strategies.length
                ? t('diag.deselect_all')
                : t('diag.select_all')}
            </Button>
          </div>
        </div>

        {/* Прогон набора: стратегии проверяются по очереди, потом выстраиваются
            по результату, и лучшая применяется сама. */}
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/20 p-3">
          <Checkbox
            id="select-all"
            checked={selected.length === zapret.strategies.length && zapret.strategies.length > 0}
            onCheckedChange={toggleAll}
          />
          <Label htmlFor="select-all" className="text-sm">
            {t('diag.test_selected')}
          </Label>
          <span className="text-xs text-muted-foreground">
            {selected.length > 0
              ? t('diag.selected_count', { count: selected.length })
              : t('diag.select_hint')}
          </span>
          {/* Ход прогона. Он идёт в главном процессе, поэтому уход с раздела
              его не рвёт, а на экране видно, что прогон идёт прямо сейчас. */}
          {busy && total > 0 ? (
            <span className="text-xs text-muted-foreground">
              {t('diag.progress_count', { done, total })}
            </span>
          ) : null}
          <div className="flex-1" />
          {busy ? (
            <Button
              variant="outline"
              size="sm"
              // Без тоста «прогон остановлен»: само нажатие и так на экране,
              // а строки недопроверенных стратегий остаются «не проверено».
              onClick={() => void window.hub.diagnostics.stop()}
            >
              <X className="h-3.5 w-3.5" />
              {t('diag.stop_run')}
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => void testSelected()}
            disabled={busy || probeBusy || !zapret.installed}
            title={probeBusy ? t('home.probe_sweep_busy') : undefined}
          >
            {running ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {running ?? t('diag.run_selected')}
          </Button>
        </div>

        {/* Как читать полоску: одна расшифровка на весь список, а не подпись
            под каждой стратегией. */}
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span>{t('diag.legend')}:</span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-4 rounded-sm bg-success" />
            {t('diag.legend_fast')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-4 rounded-sm bg-warning" />
            {t('diag.legend_slow')}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-2 w-4 rounded-sm bg-destructive" />
            {t('diag.legend_none')}
          </span>
        </p>
        <p className="text-[11px] text-muted-foreground">{t('diag.legend_note')}</p>

        {/* Строки стратегий */}
        <div className="overflow-hidden rounded-md border">
          {ranked.map((name, index) => (
            <StrategyRow
              key={name}
              name={name}
              index={index}
              tested={results[name]}
              running={running === name}
              current={zapret.strategy === name}
              leader={Boolean(best) && best.name === name && best.percent > 0}
              picked={selected.includes(name)}
              detailsOpen={opened.includes(name)}
              busy={busy}
              disabled={!zapret.installed}
              onPick={toggleSelected}
              onTest={testOne}
              onToggleDetails={toggleDetails}
              onChoose={chooseStrategy}
              t={t}
            />
          ))}
        </div>
      </section>
    </div>
    </TooltipProvider>
  )
}

/**
 * Одна стратегия — одна строка.
 *
 * В строке: галочка набора, место в рейтинге, имя, итог одной фразой,
 * полоска из отрезков (по отрезку на проверку) и три кнопки — выбрать,
 * подробности, проверить заново. Подробности раскрываются под строкой и
 * убираются так же: результат должен быть возможно убрать с глаз.
 */
/**
 * Строка стратегии не перерисовывается из-за чужих результатов.
 *
 * Во время прогона результаты приходят по одной стратегии, а без этого
 * обновлялся весь список: десятки строк с полосками, бейджами и кнопками.
 * Список длинный, поэтому на слабой машине прогон заметно притормаживал.
 */
const StrategyRow = memo(function StrategyRow({
  name,
  index,
  tested,
  running,
  current,
  leader,
  picked,
  detailsOpen,
  busy,
  disabled,
  onPick,
  onTest,
  onToggleDetails,
  onChoose,
  t
}: {
  name: string
  index: number
  tested: DiagnosticsTargetResult[] | undefined
  running: boolean
  current: boolean
  leader: boolean
  picked: boolean
  detailsOpen: boolean
  busy: boolean
  disabled: boolean
  onPick: (name: string) => void
  onTest: (name: string) => Promise<void>
  onToggleDetails: (name: string) => void
  onChoose: (name: string) => void
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const ok = tested ? tested.filter(targetOk).length : 0
  const total = tested?.length ?? 0
  const percent = total > 0 ? Math.round((ok / total) * 100) : 0
  const pings = (tested ?? []).map((item) => item.pingMs).filter((value): value is number => value !== null)
  const ms = pings.length > 0 ? Math.round(pings.reduce((sum, value) => sum + value, 0) / pings.length) : null

  const segments = segmentsOf(tested ?? [])

  return (
    <div className={cn('border-b last:border-b-0', current && 'bg-muted/30')}>
      <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
        <Checkbox
          id={`pick-${name}`}
          checked={picked}
          onCheckedChange={() => onPick(name)}
          aria-label={name}
          className="shrink-0"
        />
        <Label htmlFor={`pick-${name}`} className="sr-only">
          {name}
        </Label>

        {/* Место в рейтинге: номер после прогона, прочерк — не проверялась */}
        <span
          className="w-6 shrink-0 text-center text-xs font-semibold text-muted-foreground"
          title={t('diag.rank_hint')}
        >
          {tested ? index + 1 : '—'}
        </span>

        {leader ? <Badge variant="success">{t('diag.best_choice')}</Badge> : null}
        <StatusDot tone={running ? 'starting' : tested ? 'running' : 'stopped'} />

        <div className="min-w-0 flex-1">
          {/* Длинное имя обрезается троеточием, полное — в мини-окне.
              Мини-окно строго над текстом названия: w-fit сжимает строку до
              текста, max-w-full не даёт выйти за панель — и наведение на
              пустое место правее короткого имени окна не открывает. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <p className="w-fit max-w-full truncate text-sm font-medium">{name}</p>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs space-y-0.5">
              <p className="break-all font-medium">{name}</p>
              {tested ? (
                <>
                  <p>{t('diag.tip_summary', { ok, total, percent })}</p>
                  <p>
                    {t('diag.tip_marks', {
                      httpOk: tested.filter((item) => item.httpOk === true).length,
                      httpTotal: tested.filter((item) => item.httpOk !== null).length,
                      pingOk: tested.filter((item) => item.pingOk === true).length,
                      pingTotal: tested.filter((item) => item.pingOk !== null).length
                    })}
                  </p>
                  {ms !== null ? <p>{t('diag.tip_ping', { ms: formatMs(ms) })}</p> : null}
                </>
              ) : (
                <p>{t('diag.row_untested')}</p>
              )}
            </TooltipContent>
          </Tooltip>
          <p className="truncate text-xs text-muted-foreground">
            {tested
              ? ms === null
                ? t('diag.row_summary_no_ping', { ok, total })
                : t('diag.row_summary', { ok, total, ms: formatMs(ms) })
              : t('diag.row_untested')}
          </p>
        </div>

        {tested ? (
          <Badge variant={percent >= 75 ? 'success' : percent > 0 ? 'warning' : 'destructive'}>
            {percent}%
          </Badge>
        ) : null}

        {current ? (
          <Badge variant="muted">{t('diag.chosen_short')}</Badge>
        ) : tested && !current ? (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => onChoose(name)}
          >
            <Check className="h-3.5 w-3.5" />
            {t('diag.choose')}
          </Button>
        ) : null}

        {/* Точки по целям проверки — единственная сводка в строке (дубль
            полоской рядом путал и съедал место, уводя кнопки на вторую
            строку). Зелёная — цель ответила, жёлтая — медленно, красная —
            нет. Клик раскрывает журнал, как и кнопка справа. */}
        {segments.length > 0 ? (
          <button
            type="button"
            onClick={() => onToggleDetails(name)}
            aria-label={detailsOpen ? t('diag.collapse_hint') : t('diag.expand_hint')}
            title={t('diag.row_bar', { slow: SLOW_ANSWER_MS })}
            className="flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded px-1 transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {segments.map((state, position) => (
              <span
                key={`dot-${name}-${position}`}
                className={cn(
                  'h-2 w-2 rounded-full',
                  state === 'fast'
                    ? 'bg-success'
                    : state === 'slow'
                      ? 'bg-warning'
                      : state === 'fail'
                        ? 'bg-destructive'
                        : 'bg-muted'
                )}
              />
            ))}
          </button>
        ) : null}

        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          onClick={() => onToggleDetails(name)}
          aria-label={detailsOpen ? t('diag.collapse_hint') : t('diag.expand_hint')}
          title={detailsOpen ? t('diag.collapse_hint') : t('diag.expand_hint')}
        >
          <ScrollText className="h-3.5 w-3.5" />
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', detailsOpen && 'rotate-90')} />
        </Button>

        <Button
          variant={current ? 'default' : 'outline'}
          size="sm"
          className="h-7 text-xs"
          disabled={busy || disabled}
          onClick={() => void onTest(name)}
        >
          {running ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RotateCcw className="h-3.5 w-3.5" />
          )}
          {t('diag.test_one')}
        </Button>
      </div>

      {detailsOpen ? (
        <div className="space-y-2 border-t bg-muted/20 px-3 py-2">
          <ResultsTable results={tested ?? []} t={t} />
        </div>
      ) : null}
    </div>
  )
})

/** Коды curl, которым есть понятное объяснение. */
function ResultsTable({ results, t }: { results: DiagnosticsTargetResult[]; t: Translate }) {
  const [picked, setPicked] = useState<DiagnosticsTargetResult | null>(null)

  if (results.length === 0) {
    return <p className="text-xs text-muted-foreground">{t('diag.not_tested_yet')}</p>
  }

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('diag.targets_title')}</TableHead>
            <TableHead className="w-20 text-center">HTTP</TableHead>
            <TableHead className="w-20 text-center">PING</TableHead>
            <TableHead className="w-24 text-right">{t('diag.avg')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {results.map((result) => (
            <TableRow
              key={`${result.name}-${result.address}`}
              role="button"
              tabIndex={0}
              title={t('diag.row_details')}
              onClick={() => setPicked(result)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setPicked(result)
                }
              }}
              className="cursor-pointer transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <TableCell className="max-w-[280px]">
                <span className="truncate-cell" title={result.address}>
                  {result.name}
                </span>
                {/* Причина отказа — прямо в строке: крестик сам по себе не говорит,
                    сайт заблокирован или стратегия вообще не встала. */}
                {result.error ? (
                  <span className="mt-0.5 block truncate text-[11px] text-destructive" title={result.error}>
                    {result.error}
                  </span>
                ) : result.httpStatus > 0 ? (
                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                    {t('diag.http_status', { code: result.httpStatus })}
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-center">
                <Mark ok={result.httpOk} t={t} />
              </TableCell>
              <TableCell className="text-center">
                <Mark ok={result.pingOk} t={t} />
              </TableCell>
              <TableCell className="text-right text-xs text-muted-foreground">
                {formatMs(result.pingMs)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <TargetDialog result={picked} onClose={() => setPicked(null)} t={t} />
    </>
  )
}

/**
 * Разбор одной проверки.
 *
 * Показываем обе половины проверки отдельно — сайт и связь — и объясняем
 * отказ словами: «имя не найдено» само по себе ничего не говорит человеку,
 * а «DNS не нашёл имя» объясняет, что обход тут ни при чём.
 */
function SystemCard({ t }: { t: (key: string, params?: Record<string, string | number>) => string }) {
  const [busy, setBusy] = useState(false)
  const [checks, setChecks] = useState<SysCheck[] | null>(null)
  const [fixing, setFixing] = useState<string | null>(null)
  const [dohProvider, setDohProvider] = useState(DOH_CHOICES[0].id)
  /** Результат проверки занимает пол-экрана: его можно убрать крестиком. */
  const [open, setOpen] = useState(true)

  const run = async () => {
    setBusy(true)
    try {
      setChecks(await window.hub.sysdiag.run())
      setOpen(true)
    } catch {
      setChecks([])
    } finally {
      setBusy(false)
    }
  }

  const fix = async (id: NonNullable<SysCheck['fix']>, option?: string) => {
    setFixing(id)
    try {
      const result = await window.hub.sysdiag.fix(id, option)
      toast({
        title: result.ok
          ? t('sys.fixed', { message: result.message })
          : t('sys.fix_failed', { message: result.message }),
        variant: result.ok ? 'success' : 'destructive'
      })
      // После починки проверяем заново: человек должен видеть, что строка
      // позеленела, а не верить нам на слово.
      setChecks(await window.hub.sysdiag.run())
      // Свёрнутый результат после починки открываем: человек нажал «починить»
      // именно затем, чтобы увидеть, что стало.
      setOpen(true)
    } finally {
      setFixing(null)
    }
  }

  const problems = (checks ?? []).filter((check) => check.status === 'fail' || check.status === 'warn')

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t('sys.title')}</CardTitle>
        <CardDescription className="text-xs">{t('sys.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void run()} disabled={busy}>
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Stethoscope className="h-3.5 w-3.5" />
            )}
            {busy ? t('sys.checking') : checks ? t('sys.again') : t('sys.run')}
          </Button>
          {checks ? (
            <span className="text-xs text-muted-foreground">
              {problems.length === 0 ? t('sys.nothing') : t('sys.problems', { count: problems.length })}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">{t('sys.empty')}</span>
          )}

          {/* Крестик убирает сам список проверок: он длинный и нужен
              человеку один раз, а заголовок с кнопкой остаётся на месте. */}
          {checks && checks.length > 0 ? (
            <Button
              variant="ghost"
              size="icon"
              className="ml-auto h-7 w-7 shrink-0"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              aria-label={open ? t('sys.collapse') : t('sys.expand')}
              title={open ? t('sys.collapse') : t('sys.expand')}
            >
              {open ? <X className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </Button>
          ) : null}
        </div>

        {checks && checks.length > 0 && open ? (
          <div className="divide-y rounded-md border">
            {checks.map((check) => {
              // Настройка зашифрованного DNS уже записана: либо подтверждена
              // («ок»), либо записана в браузер, который её мог не принять.
              const dohWritten = check.status === 'ok' || check.detail !== ''
              return (
                <div key={check.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <CheckIcon status={check.status} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{t(`sys.${check.id}`)}</p>
                    <p className="text-xs text-muted-foreground">
                      {check.id === 'doh' && check.detail !== ''
                        ? // У строки про зашифрованный DNS список браузеров
                          // важнее подсказки: там же помечено, какой браузер
                          // настройку мог не принять.
                          check.detail
                        : check.status === 'ok' || check.status === 'info'
                          ? t(`sys.${check.id}.hint`)
                          : check.detail || t(`sys.${check.id}.hint`)}
                      </p>
                  </div>
                  {check.fix ? (
                    check.id === 'doh' ? (
                      <div className="flex items-center gap-2">
                        {dohWritten ? null : (
                          <Select value={dohProvider} onValueChange={setDohProvider}>
                            <SelectTrigger className="h-7 w-[9.5rem] text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {DOH_CHOICES.map((item) => (
                                <SelectItem key={item.id} value={item.id} className="text-xs">
                                  {item.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          disabled={fixing !== null}
                          onClick={() =>
                            void fix(check.fix as NonNullable<SysCheck['fix']>, dohWritten ? 'off' : dohProvider)
                          }
                        >
                          {fixing === check.fix ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Wrench className="h-3.5 w-3.5" />
                          )}
                          {fixing === check.fix ? t('sys.fixing') : dohWritten ? t('sys.doh_off') : t('sys.doh_on')}
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={fixing !== null}
                        onClick={() => void fix(check.fix as NonNullable<SysCheck['fix']>)}
                      >
                        {fixing === check.fix ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5" />
                        )}
                        {fixing === check.fix ? t('sys.fixing') : t('sys.fix')}
                      </Button>
                    )
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

/** Значок проверки: зелёная галочка, жёлтый восклицательный, красный крест. */
function CheckIcon({ status }: { status: SysCheck['status'] }) {
  if (status === 'ok') {
    return (
      <span className="inline-flex text-success">
        <Check className="h-4 w-4" strokeWidth={2.5} />
      </span>
    )
  }
  if (status === 'warn') {
    return (
      <span className="inline-flex text-warning">
        <AlertTriangle className="h-4 w-4" strokeWidth={2.5} />
      </span>
    )
  }
  if (status === 'fail') {
    return (
      <span className="inline-flex text-destructive">
        <X className="h-4 w-4" strokeWidth={2.5} />
      </span>
    )
  }
  return (
    <span className="inline-flex text-muted-foreground">
      <Info className="h-4 w-4" strokeWidth={2.5} />
    </span>
  )
}
