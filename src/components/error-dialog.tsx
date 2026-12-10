import { useEffect, useState } from 'react'
import { CircleAlert, Copy } from 'lucide-react'
import type { ErrorNotice } from '@shared/contract'
import { useLastShown } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

/** Чем вызвана ошибка — короткая подпись под заголовком. */
const SOURCE_LABEL: Record<ErrorNotice['source'], string> = {
  startup: 'при запуске программы',
  start: 'при включении обхода',
  check: 'при проверке сайтов',
  update: 'при обновлении',
  folder: 'при открытии папки',
  unknown: 'неизвестно где'
}

/**
 * Окно ошибки.
 *
 * Раньше ошибки уходили только в журнал: программа молчала, кнопка ничего не
 * делала, и понять почему было негде. Тост не годится — он исчезает и не
 * вмещает ни путь, ни текст отказа системы.
 *
 * Ошибки копятся в очередь: пока человек читает одну, прийти может другая.
 */
export function ErrorDialog({
  notice,
  onClose,
  t
}: {
  notice: ErrorNotice | null
  onClose: () => void
  t: (key: string) => string
}) {
  const [copied, setCopied] = useState(false)

  // Сбрасываем пометку «скопировано», когда открылось другое окно: иначе она
  // висела бы над уже другой ошибкой.
  useEffect(() => setCopied(false), [notice])

  // Окно гаснет с анимацией, когда notice уже null: содержимое рисуем по
  // последнему показанному, иначе заголовок и текст исчезали раньше окна.
  const shown = useLastShown(notice)

  const text = [
    `Zapret Hub — ${shown ? SOURCE_LABEL[shown.source] : ''}`,
    shown?.title ?? '',
    shown?.message ?? '',
    shown?.detail ?? ''
  ]
    .filter(Boolean)
    .join('\n')

  const copy = () => {
    // Буфер обмена может быть запрещён — тогда текст остаётся выделенным,
    // и человек скопирует его сам.
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false)
    )
  }

  return (
    <Dialog open={notice !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base text-destructive">
            <CircleAlert className="h-4 w-4" />
            {shown?.title ?? t('err.title')}
          </DialogTitle>
          <DialogDescription>
            {shown ? SOURCE_LABEL[shown.source] : t('err.title')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <p className="whitespace-pre-wrap break-words text-sm text-foreground">
            {shown?.message ?? ''}
          </p>
          {shown?.detail ? (
            <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-all rounded-md border bg-muted/30 p-2 font-mono text-[11px] text-muted-foreground">
              {shown.detail}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={copy}>
            <Copy className="h-3.5 w-3.5" />
            {copied ? t('err.copied') : t('err.copy')}
          </Button>
          <Button size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
