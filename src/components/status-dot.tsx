import { cn } from '@/lib/utils'

export type StatusTone = 'running' | 'stopped' | 'crashed' | 'starting' | 'stopping'

const TONE_CLASS: Record<StatusTone, string> = {
  running: 'bg-success',
  stopped: 'bg-zinc-600',
  crashed: 'bg-destructive',
  starting: 'bg-warning',
  stopping: 'bg-warning'
}

/**
 * Точка состояния.
 *
 * Круглая: цвет читается мгновенно, и форма не спорит с остальным
 * интерфейсом. Когда компонент работает, вокруг точки расходится ровное
 * кольцо — видно, что дело живое, а не зависло.
 */
export function StatusDot({ tone, className }: { tone: StatusTone; className?: string }) {
  const active = tone === 'running' || tone === 'starting'
  return (
    <span className={cn('relative inline-flex h-2.5 w-2.5 shrink-0', className)}>
      {active ? (
        <span
          className={cn(
            'absolute inset-0 animate-pulse-ring rounded-full',
            TONE_CLASS[tone]
          )}
          aria-hidden="true"
        />
      ) : null}
      <span className={cn('relative inline-flex h-2.5 w-2.5 rounded-full', TONE_CLASS[tone])} />
    </span>
  )
}

const TONE_FILL: Record<StatusTone, string> = {
  running: 'fill-success',
  stopped: 'fill-zinc-600',
  crashed: 'fill-destructive',
  starting: 'fill-warning',
  stopping: 'fill-warning'
}

/** Насколько состояние здорово: меньше — лучше. */
const TONE_RANK: Record<StatusTone, number> = {
  running: 0,
  starting: 1,
  stopping: 2,
  stopped: 3,
  crashed: 4
}

/**
 * Точка обхода — одна на оба компонента.
 *
 * Оба компонента в одном состоянии — точка одноцветная. В разных — левая
 * половина говорит о том, что работает, правая — о том, что нет: зелёная с
 * серой, если один выключен, зелёная с красной, если один упал. Три точки
 * подряд читались как три разных обхода, хотя обход один и состояние у него
 * одно; делить его пополам понятнее, чем перечислять.
 */
export function BypassDot({ tones, className }: { tones: StatusTone[]; className?: string }) {
  const ranked: StatusTone[] = tones.length > 0 ? [...tones].sort((a, b) => TONE_RANK[a] - TONE_RANK[b]) : ['stopped']
  const left = ranked[0]
  const right = ranked[ranked.length - 1]
  const split = left !== right

  return (
    <svg
      viewBox="0 0 10 10"
      className={cn('shrink-0', className ?? 'h-2.5 w-2.5')}
      aria-hidden="true"
    >
      <circle cx="5" cy="5" r="4.5" className={TONE_FILL[left]} />
      {/* Правая половина: дуга сверху вниз по правому краю. */}
      {split ? <path d="M5 0.5a4.5 4.5 0 0 1 0 9z" className={TONE_FILL[right]} /> : null}
    </svg>
  )
}

/** Текст состояния — тот же смысл, что и у точки. */
export function statusTone(status: string): StatusTone {
  if (status === 'running') return 'running'
  if (status === 'starting') return 'starting'
  if (status === 'stopping') return 'stopping'
  if (status === 'crashed') return 'crashed'
  return 'stopped'
}
