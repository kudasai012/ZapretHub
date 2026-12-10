import { useEffect, useState } from 'react'
import { Download, PackageOpen } from 'lucide-react'
import type { ComponentKey, HomeState } from '@shared/contract'
import { translate, type Lang } from '@/i18n'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

/**
 * Предложение установить недостающие компоненты при запуске.
 *
 * Программа без компонентов — это пустая оболочка: ни Discord, ни YouTube не
 * починить. Раньше первым делом человек видел дважды «Не установлен» и должен
 * был сам догадаться, что делать. Теперь программа сама спрашивает, скачать ли
 * их, — и «Позже» не мешает: предложение вернётся при следующем запуске.
 *
 * Человек выбирает галочками, что именно ставить: оба компонента, один из них
 * или ни одного — тогда ничего не качается, а окно просто закрывается.
 *
 * Предложение не показывается, пока идёт скачивание: окно хода дела важнее.
 */
export function MissingComponentsDialog({
  home,
  lang,
  busy,
  dismissed,
  onInstall,
  onLater
}: {
  home: HomeState | null
  lang: Lang
  /** Уже что-то качаем: не лезем со своим окном. */
  busy: boolean
  /** Человек нажал «Позже»: до следующего запуска не спрашиваем. */
  dismissed: boolean
  onInstall: (keys: ComponentKey[]) => void
  onLater: () => void
}) {
  const t = (key: string, params?: Record<string, string | number>): string =>
    translate(lang, key, params)

  const missing: ComponentKey[] = []
  if (home) {
    if (!home.zapret.installed) missing.push('zapret')
    if (!home.tgws.installed) missing.push('tgws')
  }
  const open = missing.length > 0 && !busy && !dismissed

  // Отмечены по умолчанию все недостающие: обычно человеку нужны оба, а снять
  // галочку легче, чем искать её. Пока окно закрыто, выбора нет — сбрасываем
  // на «всё недостающее», чтобы следующий запуск начинался с чистого листа.
  const [checked, setChecked] = useState<ComponentKey[] | null>(null)
  useEffect(() => {
    if (!open) setChecked(null)
  }, [open])
  const selected = checked ?? missing

  const toggle = (key: ComponentKey, value: boolean): void => {
    const base = checked ?? missing
    setChecked(value ? [...base.filter((item) => item !== key), key] : base.filter((item) => item !== key))
  }

  const install = (): void => {
    // Ничего не отмечено — ничего и не качаем: окно просто закрывается,
    // как «Позже», а не как «скачаем всё подряд».
    if (selected.length > 0) onInstall(selected)
    onLater()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onLater())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <PackageOpen className="h-4 w-4 text-warning" />
            {t('home.missing_title')}
          </DialogTitle>
          <DialogDescription>{t('home.missing_body')}</DialogDescription>
        </DialogHeader>

        {/* Что ставить — решает человек, а не программа: галочки на каждый
            недостающий компонент. */}
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">{t('home.missing_pick')}</p>
          <div className="space-y-2 rounded-lg border border-border/60 p-3">
            {missing.includes('zapret') ? (
              <Label
                htmlFor="missing-zapret"
                className="flex cursor-pointer items-center gap-3 text-sm font-normal"
              >
                <Checkbox
                  id="missing-zapret"
                  checked={selected.includes('zapret')}
                  onCheckedChange={(value) => toggle('zapret', value === true)}
                />
                {t('zapret.title')}
              </Label>
            ) : null}
            {missing.includes('tgws') ? (
              <Label
                htmlFor="missing-tgws"
                className="flex cursor-pointer items-center gap-3 text-sm font-normal"
              >
                <Checkbox
                  id="missing-tgws"
                  checked={selected.includes('tgws')}
                  onCheckedChange={(value) => toggle('tgws', value === true)}
                />
                {t('tgws.title')}
              </Label>
            ) : null}
          </div>
        </div>

        <p className="text-xs text-muted-foreground">{t('home.missing_note')}</p>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onLater}>
            {t('home.missing_later')}
          </Button>
          {/* Кнопка жива даже без галочек: тогда она просто закрывает окно,
              не качая ничего, — обещание «ничего не отмечено, ничего не
              скачалось» читается в самой кнопке. */}
          <Button size="sm" onClick={install}>
            <Download className="h-3.5 w-3.5" />
            {selected.length > 0 ? t('home.missing_selected', { count: selected.length }) : t('home.missing_none')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
