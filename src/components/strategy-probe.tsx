import { useEffect, useState, useSyncExternalStore } from 'react'
import type { DiagnosticsTargetResult } from '@shared/contract'
import { Loader2, Play, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Mark, TargetDialog, type Translate } from '@/components/target-details'
import { SEGMENT_CLASS, probeSummary, segmentsOf } from '@/lib/probe'
import { cn, formatMs } from '@/lib/utils'

/**
 * Проверка выбранной стратегии — прямо с главной.
 *
 * Раньше за этим надо было уходить в Диагностику и запускать прогон набора:
 * человек просто хотел знать, работает ли то, что у него выбрано сейчас.
 * Правила те же, что в Диагностике (те же цели и тот же зачёт), — иначе
 * стратегия была бы «рабочей» в одном месте и «нерабочей» в другой.
 *
 * Работающий обход проверка не трогает: гасить его ради проверки значит
 * оставлять человека без связи на минуту. Стоящий — поднимает на время
 * проверки и гасит потом, о чём честно написано под панелью.
 */

/**
 * Состояние проверки живёт в модуле, а не в компоненте.
 *
 * Страницы размонтируются при переходе между разделами, и состояние в
 * useState умирало вместе со страницей: человек запустил проверку, ушёл в
 * Диагностику, вернулся — а на экране снова «Проверить», хотя замеры ещё
 * идут, и результат проверки пропал в никуда. Модуль переживает
 * размонтирование: проверка добегает, и результат ждёт человека на месте.
 */
interface ProbeState {
  results: DiagnosticsTargetResult[] | null
  busy: boolean
  failure: string
  /** Проверку запускали из этого окна: её ход мы отслеживаем сами. */
  tracked: boolean
}

let probeState: ProbeState = { results: null, busy: false, failure: '', tracked: false }
const listeners = new Set<() => void>()

const setProbe = (patch: Partial<ProbeState>): void => {
  probeState = { ...probeState, ...patch }
  for (const listener of listeners) listener()
}

const subscribeProbe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const getProbeState = (): ProbeState => probeState

/** Новая проверка начинается с чистого листа: прошлый результат уже закрыт. */
const runProbe = async (): Promise<void> => {
  setProbe({ busy: true, failure: '', results: null, tracked: true })
  // Диагностика слушает это событие и на время проверки гасит свои кнопки:
  // обе проверки гоняют один и тот же winws, и вместе их результаты лгут.
  window.dispatchEvent(new Event('probe:busy'))
  try {
    const answer = await window.hub.diagnostics.probeCurrent()
    if (!answer.ok && answer.reason === 'busy') {
      // Пока шёл запрос, прогон в Диагностике успел начаться: молча
      // уступаем — кнопка погашена, и человек видит почему.
      setProbe({ results: null })
      return
    }
    // «stopped» — проверку оборвали снаружи: не ошибка, показывать нечего.
    if (answer.reason === 'stopped') {
      setProbe({ results: null, failure: '' })
      return
    }
    setProbe({
      results: answer.results.length > 0 ? answer.results : null,
      failure: answer.ok ? '' : answer.reason
    })
  } catch (error) {
    setProbe({ failure: error instanceof Error ? error.message : String(error) })
  } finally {
    setProbe({ busy: false })
    window.dispatchEvent(new Event('probe:done'))
  }
}

export function StrategyProbe({
  strategy,
  bypassRunning,
  t
}: {
  strategy: string
  bypassRunning: boolean
  t: Translate
}) {
  const { results, busy, failure } = useSyncExternalStore(subscribeProbe, getProbeState)
  const [picked, setPicked] = useState<DiagnosticsTargetResult | null>(null)
  // В Диагностике идёт прогон набора: он поднимает и гасит winws по
  // очереди, и наша проверка в это время померила бы чужую стратегию.
  // Слушаем ход прогона и на это время кнопку гасим.
  const [sweepBusy, setSweepBusy] = useState(false)

  useEffect(() => {
    let alive = true
    void window.hub.diagnostics.status().then((value) => {
      if (alive) setSweepBusy(value.busy)
    })
    const offTick = window.hub.on('diagnostics:progress', () => setSweepBusy(true))
    const offDone = window.hub.on('diagnostics:done', () => setSweepBusy(false))
    return () => {
      alive = false
      offTick()
      offDone()
    }
  }, [])

  /**
   * Окно перезагрузили посреди чужой проверки (её запускал не этот
   * экземпляр): промис той проверки потерян, но она ещё идёт в главном
   * процессе. Честно крутим спиннер и опрашиваем, пока она не кончится.
   */
  useEffect(() => {
    if (getProbeState().tracked) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const sync = async (): Promise<void> => {
      const status = await window.hub.diagnostics.probeStatus()
      if (!alive) return
      if (status.busy) {
        if (!getProbeState().busy) {
          setProbe({ busy: true })
          window.dispatchEvent(new Event('probe:busy'))
        }
        timer = setTimeout(() => void sync(), 2000)
      } else if (getProbeState().busy) {
        setProbe({ busy: false })
        window.dispatchEvent(new Event('probe:done'))
      }
    }
    void sync()
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
    }
  }, [])

  const summary = results ? probeSummary(results) : null
  const segments = results ? segmentsOf(results) : []

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium">{t('home.probe_title')}</p>
        <span className="min-w-0 break-all font-mono text-xs text-muted-foreground">
          {strategy || t('home.probe_no_strategy')}
        </span>
        <div className="flex-1" />
        {/* Результат остаётся на экране, пока человек его не прочитал:
            повторный щелчок в спешке не стирает то, что он ещё не досмотрел.
            Чтобы проверить снова, сначала закрывают результат — одна кнопка
            на месте другой, лишнего ряда не появляется. */}
        {busy ? (
          // Проверка идёт до конца сама, отмены здесь нет: обрыв посреди
          // замеров путал (после «стопа» панель говорила «обход стоит») и
          // оставлял поднятый ради проверки winws догорать в фоне. Отменять
          // умеет только прогон в Диагностике — там стоп резкий и честный.
          <Button size="sm" variant="outline" className="h-7 shrink-0 text-xs" disabled>
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('home.probe_running')}
          </Button>
        ) : results ? (
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 text-xs"
            onClick={() => setProbe({ results: null, failure: '' })}
          >
            <X className="h-3.5 w-3.5" />
            {t('home.probe_close')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="h-7 shrink-0 text-xs"
            disabled={strategy === '' || sweepBusy}
            title={sweepBusy ? t('home.probe_sweep_busy') : undefined}
            onClick={() => void runProbe()}
          >
            <Play className="h-3.5 w-3.5" />
            {t('home.probe_run')}
          </Button>
        )}
      </div>

      {results && summary ? (
        <>
          {/* Полоска: один отрезок на цель — видно не только «сколько», но и
              «где» стратегия подводит. */}
          <div className="flex h-1.5 w-full items-stretch gap-px">
            {segments.map((state, position) => (
              <span
                key={position}
                className={cn('h-full flex-1 rounded-sm', SEGMENT_CLASS[state])}
              />
            ))}
          </div>

          <p className="text-xs text-muted-foreground">
            {summary.ms === null
              ? t('home.probe_summary_no_ping', { ok: summary.ok, total: summary.total })
              : t('home.probe_summary', {
                  ok: summary.ok,
                  total: summary.total,
                  ms: formatMs(summary.ms)
                })}
          </p>

          {/* Строка цели открывает подробности — те же, что в Диагностике. */}
          <div className="space-y-0.5">
            {results.map((item) => (
              <button
                key={`${item.name}-${item.address}`}
                type="button"
                onClick={() => setPicked(item)}
                className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Mark ok={item.httpOk} t={t} />
                <span className="truncate text-xs">{item.name}</span>
                <span className="ml-auto shrink-0 truncate text-[11px] text-muted-foreground">
                  {item.error ||
                    (item.httpStatus > 0
                      ? t('diag.http_status', { code: item.httpStatus })
                      : formatMs(item.pingMs))}
                </span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {failure ? t('home.probe_failed', { reason: failure }) : t('home.probe_hint')}
        </p>
      )}

      {/* Обещание, которое панель даёт молча, лучше написать: обход на время
          проверки поднимается, даже если человек его не включал. */}
      {!bypassRunning ? (
        <p className="text-[11px] text-muted-foreground">{t('home.probe_restart_note')}</p>
      ) : null}

      <TargetDialog result={picked} onClose={() => setPicked(null)} t={t} />
    </div>
  )
}
