import { useState } from 'react'
import { Loader2, Plus } from 'lucide-react'
import type { AppConfig, ZapretState } from '@shared/contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { mergeListText, parseAddresses } from '@/lib/addresses'
import { useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'

/**
 * Куда попадают адреса, добавленные с Главной.
 *
 * Свой список, а не общий из пакета: при обновлении zapret общие списки
 * перезаписываются, и добавленное человеком пропало бы при первом же
 * обновлении компонента.
 */
export const USER_LIST = 'list-general-user.txt'

/**
 * Строка «добавить адреса» под проверкой стратегии.
 *
 * Проверка стратегии отвечает на вопрос «работает ли то, что включено», и
 * первый же ответ человека на «не работает» — добавить сайт в список. Раньше
 * ради этого нужно было идти в Компоненты, выбирать из выпадающего списка
 * нужный файл и не забыть потом перезапустить обход: без перезапуска файл
 * сохранён, но не действует, потому что winws читает списки при старте.
 *
 * Здесь то же самое делается одной строкой: вставили ссылку — адрес уехал
 * в список, обход перезапустился сам.
 */
export function AddressAdder({
  config,
  zapret,
  onRefresh,
  onChanged
}: {
  config: AppConfig
  zapret: ZapretState | null
  onRefresh: () => void
  /** Список пополнился — интерфейсу пора перечитать состояние обхода. */
  onChanged?: () => void
}) {
  const t = useT(config.general.language)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  const installed = zapret?.installed ?? false
  if (!installed) return null

  // «Запускается» — тоже живой: без перезапуска поднимающийся winws останется
  // со старым списком. Не живой — только честный «остановлен».
  const running = !!zapret && zapret.status !== 'stopped'


  const add = async (): Promise<void> => {
    const hosts = parseAddresses(text)
    if (hosts.length === 0) {
      toast({ title: t('home.addresses_nothing'), variant: 'warning' })
      return
    }
    setBusy(true)
    try {
      const current = await window.hub.zapret.readList(USER_LIST)
      const merged = mergeListText(current, hosts)
      if (merged.added.length === 0) {
        // Всё уже в списке: перезапускать обход ради пустого места незачем.
        toast({ title: t('home.addresses_exists'), variant: 'success' })
        setText('')
        return
      }
      await window.hub.zapret.writeList(USER_LIST, merged.text)
      // Списки читаются winws при старте, поэтому без перезапуска правка
      // осталась бы лежать в файле мимо работающего обхода.
      let restarted = false
      if (running) {
        // Одна команда вместо stop+start: остановка дождётся свободного
        // фильтра WinDivert, и запуск не упрётся в занятую прежнюю копию.
        const result = await window.hub.process.restart('zapret')
        // «запуск остановлен» — чужой «стоп» посреди перезапуска: не сбой, а
        // намерение человека. Не ошибка, но и не «перезапущен»: обход стоит,
        // и честная формулировка ниже — «применится при следующем запуске».
        restarted = result.ok
        if (!result.ok && !/остановлен/.test(result.reason)) {
          toast({
            title: t('home.addresses_restart_failed', { error: result.reason }),
            variant: 'destructive'
          })
          return
        }
      }
      toast({
        title: restarted
          ? t('home.addresses_added', { count: merged.added.length })
          : t('home.addresses_saved', { count: merged.added.length }),
        description: merged.added.join(', '),
        variant: 'success'
      })
      setText('')
      onRefresh()
      onChanged?.()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void add()
          }}
          disabled={busy}
          spellCheck={false}
          placeholder={t('home.addresses_placeholder')}
          aria-label={t('home.addresses_title')}
          className="h-8 min-w-[240px] flex-1 text-xs"
        />
        {/* Белая, а не как все: единственное действие на Главной, которое и
            нужно от человека, — добавить адрес. */}
        <Button size="sm" variant="bright" disabled={busy} onClick={() => void add()}>
          <Plus className="h-3.5 w-3.5" />
          {t('home.addresses_add')}
        </Button>
      </div>
      {/*
        Пока идёт запись и перезапуск, строка молчала бы и выглядела как
        зависшая: кнопка погашена, а что происходит — непонятно. Раньше здесь
        стояла подсказка про https:// и запятые; она объясняла очевидное и
        занимала место, а состояния не показывала.
      */}
      {busy ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t('common.restarting')}
        </p>
      ) : null}
    </div>
  )
}
