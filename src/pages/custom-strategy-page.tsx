import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, FileCode2, FolderOpen, Loader2, Save } from 'lucide-react'
import type { AppConfig, ZapretState } from '@shared/contract'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useT } from '@/hooks/use-hub'
import { toast } from '@/hooks/use-toast'

/**
 * Своя стратегия: весь custom.bat целиком, без посредников.
 *
 * Вкладка существует, только пока включён тумблер в настройках («Это для
 * опытных пользователей»): случайному человеку редактор не нужен, а тому,
 * кто правит стратегии руками, нужен весь файл, а не поля поверх него.
 *
 * Сохранение — это запись файла. Если custom.bat выбран текущей стратегией
 * и обход работает, обход перезапускается сам: winws читает стратегию при
 * старте, и без перезапуска правка лежала бы в файле мимо работающего
 * обхода.
 */
export function CustomStrategyPage({
  config,
  zapret,
  onRefresh
}: {
  config: AppConfig
  zapret: ZapretState | null
  onRefresh: () => void
}) {
  const t = useT(config.general.language)
  const [text, setText] = useState('')
  // Эталон — то, что лежит в файле: «Сохранить» горит, только когда правка
  // действительно что-то меняет. Написали и стёрли то же самое — менять
  // нечего, и кнопка гаснет.
  const [saved, setSaved] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  // «Есть несохранённая правка» нужно и обработчику события — тот живёт
  // вне рендера и видит только ref.
  const dirtyRef = useRef(false)

  const installed = zapret?.installed ?? false
  const isCurrent = zapret?.strategy === 'custom.bat'
  const dirty = loaded && text !== saved
  dirtyRef.current = dirty
  const running = zapret?.status === 'running'

  useEffect(() => {
    if (!installed) return
    let alive = true
    window.hub.zapret
      .readCustomBat()
      .then((content) => {
        if (!alive) return
        setText(content)
        setSaved(content)
        setLoaded(true)
      })
      .catch((error: unknown) => {
        toast({
          title: t('custom.load_failed'),
          description: error instanceof Error ? error.message : String(error),
          variant: 'destructive'
        })
      })
    return () => {
      alive = false
    }
    // Загружаем один раз: перечитывать файл при каждом чихе значило бы
    // затереть незаконченную правку.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installed])

  // Файл поменяли снаружи (блокнот и т.п.): главный процесс следит за
  // custom.bat и присылает новый текст. Показываем его, только если своей
  // правки нет, — незаконченное затирать нельзя.
  useEffect(() => {
    return window.hub.on('custom:changed', (content) => {
      if (dirtyRef.current) return
      setText(content)
      setSaved(content)
      setLoaded(true)
    })
  }, [])

  const save = async (): Promise<void> => {
    setBusy(true)
    try {
      await window.hub.zapret.writeCustomBat(text)
      setSaved(text)
      // Стратегия читается winws при старте: если правят текущую, перезапуск
      // обязателен, иначе работает старое.
      let restarted = false
      if (isCurrent && running) {
        const stopped = await window.hub.process.stop('zapret')
        if (stopped.ok) {
          const started = await window.hub.process.start('zapret')
          restarted = started.ok
          if (!started.ok) {
            toast({
              title: t('home.addresses_restart_failed', { error: started.reason }),
              variant: 'destructive'
            })
            return
          }
        } else {
          toast({
            title: t('home.addresses_restart_failed', { error: stopped.reason }),
            variant: 'destructive'
          })
          return
        }
      }
      toast({
        title: restarted ? t('custom.saved_restarted') : t('custom.saved'),
        variant: 'success'
      })
      onRefresh()
    } catch (error) {
      toast({
        title: t('custom.save_failed'),
        description: error instanceof Error ? error.message : String(error),
        variant: 'destructive'
      })
    } finally {
      setBusy(false)
    }
  }


  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <FileCode2 className="h-4 w-4 shrink-0" />
            {t('custom.title')}
          </CardTitle>
          <CardDescription className="text-xs">{t('custom.desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!installed ? (
            <p className="text-sm text-muted-foreground">{t('custom.not_installed')}</p>
          ) : (
            <>
              <textarea
                ref={area}
                value={text}
                onChange={(event) => setText(event.target.value)}
                // Выделенные строки браузер позволяет «перетащить» мышью:
                // зажал выделение чуть дольше — и кусок стратегии уехал в
                // другое место, ломая команду. Для командного файла это
                // только вредит: переносы здесь делают вырезанием.
                onDragStart={(event) => event.preventDefault()}
                onDrop={(event) => event.preventDefault()}
                disabled={!loaded || busy}
                spellCheck={false}
                aria-label={t('custom.title')}
                className="h-[46vh] min-h-56 w-full resize-none rounded-md border bg-background p-3 font-mono text-xs leading-5 outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="bright" disabled={busy || !dirty} onClick={() => void save()}>
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  {t('custom.save')}
                </Button>
                {/* Файл лежит в папке пакета zapret: иногда проще открыть его
                    проводником, чем вспоминать путь. */}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void window.hub.shell.openPath('zapret')}
                  title={zapret?.dir}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {t('custom.open_dir')}
                </Button>
                {/* «Сделать текущей» больше нет: текущая стратегия
                    выбирается в списке на странице компонентов — там она
                    одна и понятно, что именно работает. */}
                {busy ? (
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {t('common.restarting')}
                  </span>
                ) : null}
              </div>
              <p className="flex items-start gap-2 text-xs text-muted-foreground">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                {t('custom.warn')}
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
