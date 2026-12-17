import { useEffect, useState } from 'react'
import { Check, Download, Loader2, TriangleAlert } from 'lucide-react'
import type { AppReleaseInfo, AppUpdateInfo, UpdateProgress } from '@shared/contract'
import { BACKLOG_STEP, backlogReleases } from '@/lib/release-backlog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { MarkdownView } from '@/components/markdown-view'
import { toast } from '@/hooks/use-toast'

/** Как называется то, что обновляется. */
const NAMES: Record<UpdateProgress['target'], string> = {
  zapret: 'zapret-discord-youtube',
  tgws: 'tg-ws-proxy',
  app: 'Zapret Hub'
}

/**
 * Окно хода обновления.
 *
 * Проценты настоящие — их считает curl и присылает главный процесс, поэтому
 * полоса не притворяется, что что-то делает, когда скачивание стоит.
 */
export function UpdateProgressDialog({
  progress,
  minimized,
  onMinimize,
  onOpen,
  t
}: {
  progress: UpdateProgress | null
  /** Окно свёрнуто в боковое меню: скачивание идёт дальше. */
  minimized: boolean
  /** Убрать окно с глаз, оставив скачивание: ESC, крестик, щелчок вне окна. */
  onMinimize: () => void
  /** Вернуть окно на место из бокового меню. */
  onOpen: () => void
  t: (key: string) => string
}) {
  // закрывается само, когда дело сделано или сорвалось
  const finished = progress?.stage === 'done' || progress?.stage === 'error'
  const open = progress !== null && !finished && !minimized

  /**
   * ESC и крестик сворачивают окно, а не закрывают его.
   *
   * Главный процесс продолжает присылать проценты, пока качает. Если бы ESC
   * закрывал окно совсем, следующий же процент открывал бы его снова — и
   * получалось, что «закрыть» невозможно. Поэтому оба способа убрать окно с
   * глаз делают одно: оставляют ход дела в боковом меню.
   */
  const hide = (): void => onMinimize()

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpen() : hide())}>
      <DialogContent
        className="max-w-md"
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          hide()
        }}
        onPointerDownOutside={(event) => {
          // щелчок вне окна — тот же смысл, что ESC: убрать окно, не трогая скачивание
          event.preventDefault()
          hide()
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Download className="h-4 w-4" />
            {progress ? NAMES[progress.target] : ''}
          </DialogTitle>
          <DialogDescription>
            {progress?.stage === 'unpack' ? t('upd.stage_unpack') : t('upd.stage_download')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Progress value={progress?.percent ?? 0} />
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{progress?.message ?? ''}</span>
            <span>{progress?.percent ?? 0}%</span>
          </div>
        </div>

        <DialogFooter>
          {/* «Свернуть» не отменяет скачивание: оно продолжается, а ход дела
              видно в боковом меню — туда же ведёт щелчок по этому пункту. */}
          <Button variant="outline" size="sm" onClick={onMinimize}>
            {t('upd.hide')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Окно «что изменилось»: заметки к релизу Zapret Hub.
 *
 * Открывается из плашки в боковом меню и по кнопке «Проверить» в настройках.
 */
export function ReleaseNotesDialog({
  info,
  open,
  onOpenChange,
  t,
  busy: busyOutside = false
}: {
  info: AppUpdateInfo | null
  open: boolean
  onOpenChange: (open: boolean) => void
  t: (key: string, params?: Record<string, string | number>) => string
  /**
   * Обновление программы уже идёт — кнопку надо погасить.
   *
   * Без этого вторую установку можно запустить поверх первой: окно свёрнуто,
   * состояние хода дела к тому моменту уже стёрто, и кнопка снова живая.
   */
  busy?: boolean
}) {
  const [busy, setBusy] = useState(false)
  // Почему не получилось. Раньше провал не показывался вовсе: кнопка гасила
  // спиннер, окно оставалось открытым, и выглядело это как «кнопка не работает».
  const [error, setError] = useState('')
  // Прошлые выпуски между установленной версией и свежей: пропустивший
  // несколько обновлений дочитывает их кнопкой «Ещё изменения». null —
  // список ещё едет с GitHub; пустой массив — дочитывать нечего (человек
  // обновлялся регулярно), и кнопки нет вовсе.
  const [backlog, setBacklog] = useState<AppReleaseInfo[] | null>(null)
  const [revealed, setRevealed] = useState(0)

  useEffect(() => {
    if (open) {
      setBusy(false)
      setError('')
    }
  }, [open])

  useEffect(() => {
    if (!open || !info) return
    setBacklog(null)
    setRevealed(0)
    let cancelled = false
    // Метод моложе самого окна: старый мост (программа ещё не обновилась)
    // его не отдаёт — тогда просто живём без кнопки, а не падаем.
    Promise.resolve()
      .then(() => (window.hub.appUpdate.releases ? window.hub.appUpdate.releases() : []))
      .then((list) => {
        if (!cancelled) setBacklog(backlogReleases(list, info.current, info.latest))
      })
      .catch(() => {
        if (!cancelled) setBacklog([])
      })
    return () => {
      cancelled = true
    }
  }, [open, info])

  const update = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await window.hub.appUpdate.apply()
      if (result.ok) {
        onOpenChange(false)
        return
      }
      setError(result.message || t('appupd.apply_failed'))
      toast({ title: t('appupd.apply_failed'), description: result.message, variant: 'destructive' })
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown)
      setError(message)
      toast({ title: t('appupd.apply_failed'), description: message, variant: 'destructive' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open && info !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Zapret Hub {info?.latest ?? ''}</DialogTitle>
          <DialogDescription>
            Сейчас стоит {info?.current ?? ''}. Что изменилось:
          </DialogDescription>
        </DialogHeader>

        {/* Разметкой, а не текстом: заметку о выпуске пишут на GitHub, и без
            этого вместо заголовков и списков человек видит «### » и «* ». */}
        <div className="max-h-64 overflow-y-auto rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
          {info?.notes?.trim() ? <MarkdownView text={info.notes} /> : t('appupd.no_notes')}
          {(backlog ?? []).slice(0, revealed).map((release) => (
            <div key={release.version} className="mt-3 border-t border-border/60 pt-3">
              <div className="mb-1 font-semibold text-foreground">Zapret Hub {release.version}</div>
              {release.notes.trim() ? <MarkdownView text={release.notes} /> : t('appupd.no_notes')}
            </div>
          ))}
          {backlog !== null && revealed < backlog.length ? (
            // По центру снизу: пролистал до конца — дочитал прошлые выпуски.
            <div className="mt-3 flex justify-center">
              <Button variant="outline" size="sm" onClick={() => setRevealed((n) => n + BACKLOG_STEP)}>
                {t('appupd.more_changes')}
              </Button>
            </div>
          ) : null}
        </div>

        {error ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
          <Button onClick={() => void update()} disabled={busy || busyOutside}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {t('appupd.update_now')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Маленькая плашка «готово / сбой» — показывается после окна прогресса. */
export function UpdateResultBadge({ progress }: { progress: UpdateProgress | null }) {
  if (!progress) return null
  if (progress.stage === 'done') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-success">
        <Check className="h-3 w-3" />
        {progress.message}
      </span>
    )
  }
  if (progress.stage === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-destructive">
        <TriangleAlert className="h-3 w-3" />
        {progress.message}
      </span>
    )
  }
  return null
}
