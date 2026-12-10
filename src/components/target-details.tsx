import type { DiagnosticsTargetResult } from '@shared/contract'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Check, X } from 'lucide-react'
import { formatMs } from '@/lib/utils'

/** Подписи: ключ и, если нужно, подстановки. */
export type Translate = (key: string, params?: Record<string, string | number>) => string

const EXPLAINED_CURL = [6, 7, 28, 35, 52, 54, 56, 60]

/** Что показать про проверку сайта одной строкой. */
function httpLine(result: DiagnosticsTargetResult, t: Translate): string {
  if (result.httpOk === null) return t('diag.http_skipped')
  if (result.httpStatus > 0) return t('diag.http_ok', { code: result.httpStatus })
  return result.error || t('diag.http_none')
}

/** Почему проверка сайта вышла такой — простым языком. */
function httpNote(result: DiagnosticsTargetResult, t: Translate): string {
  if (result.httpOk === null) return ''
  if (result.httpOk) return t('diag.note_http_ok')
  // ответ с кодом — не отказ соединения: сайт живой, просто ответил не тем
  if (result.httpStatus > 0) return t('diag.explain_status', { code: result.httpStatus })
  if (result.httpCode > 0) {
    return EXPLAINED_CURL.includes(result.httpCode)
      ? t(`diag.explain_${result.httpCode}`)
      : t('diag.explain_other', { code: result.httpCode })
  }
  return t('diag.explain_no_status')
}

/** Что показать про проверку связи одной строкой. */
function pingLine(result: DiagnosticsTargetResult, t: Translate): string {
  if (result.pingOk === null) return t('diag.ping_skipped')
  if (result.pingOk) return t('diag.ping_ok', { ms: formatMs(result.pingMs) })
  return t('diag.ping_none')
}

/**
 * Подробности по целям: раскрываются кнопкой и так же убираются.
 *
 * Строка цели нажимается вся: щелчок открывает разбор одной проверки — что
 * именно ответило, каким кодом и что это значит. Раньше причина отказа
 * помещалась в строку таблицы одной обрезанной надписью, и понять по ней,
 * сайт недоступен или его имя просто не находится, было нельзя.
 */
export function Mark({
  ok,
  t
}: {
  ok: boolean | null
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  if (ok === null) {
    return <span className="text-xs text-muted-foreground">—</span>
  }
  if (ok) {
    return (
      <span title={t('diag.ok')} className="inline-flex text-success">
        <Check className="h-4 w-4" strokeWidth={2.5} />
      </span>
    )
  }
  return (
    <span title={t('diag.no_access')} className="inline-flex text-destructive">
      <X className="h-4 w-4" strokeWidth={2.5} />
    </span>
  )
}

/**
 * Диагностика системы: проверки из `service.bat` пакета zapret.
 *
 * Зачем отдельным блоком. Прежняя диагностика умела только «отвечают ли сайты»,
 * а причина чаще всего не в стратегии: включён системный прокси, стоит Adguard,
 * в системе осталась служба WinDivert от чужой копии winws, пакет распакован в
 * папку с кириллицей. Человек этого не видит и идёт перезагружать компьютер.
 *
 * Там, где причина чинится кнопкой, кнопка тут же и есть: удалить службу
 * WinDivert, снять чужой обход, включить TCP-метки, почистить кэш Discord.
 */
export function TargetDialog({
  result,
  onClose,
  t
}: {
  result: DiagnosticsTargetResult | null
  onClose: () => void
  t: Translate
}) {
  const note = result ? httpNote(result, t) : ''
  const pingNote = result && result.pingOk === false ? t('diag.note_ping_fail') : ''

  return (
    <Dialog open={result !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="data-[state=closed]:animate-none sm:max-w-md">
        {result ? (
          <>
            <DialogHeader>
              <DialogTitle className="truncate">{result.name}</DialogTitle>
              <DialogDescription className="break-all font-mono text-xs">
                {result.address}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <div className="flex gap-2.5">
                <span className="mt-0.5 shrink-0">
                  <Mark ok={result.httpOk} t={t} />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs text-muted-foreground">{t('diag.detail_http')}</p>
                  <p className="text-sm">{httpLine(result, t)}</p>
                  {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
                </div>
              </div>

              <div className="flex gap-2.5">
                <span className="mt-0.5 shrink-0">
                  <Mark ok={result.pingOk} t={t} />
                </span>
                <div className="min-w-0 space-y-1">
                  <p className="text-xs text-muted-foreground">{t('diag.detail_ping')}</p>
                  <p className="text-sm">{pingLine(result, t)}</p>
                  {pingNote ? <p className="text-xs text-muted-foreground">{pingNote}</p> : null}
                </div>
              </div>

              {result.pingOk ? (
                <p className="text-xs text-muted-foreground">
                  {t('diag.detail_avg')}: {formatMs(result.pingMs)}
                </p>
              ) : null}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

/** Галочка, крестик или прочерк — три состояния проверки. */