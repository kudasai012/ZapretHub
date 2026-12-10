import { useEffect, useState } from 'react'
import { Minus, Square, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useT } from '@/hooks/use-hub'

/**
 * Своя верхняя полоса окна.
 *
 * Окно без рамки, поэтому кнопки свёртывания, разворота и закрытия рисуем
 * сами. Пустое место полосы перетаскивается, а кнопки внутри исключены из
 * перетаскивания. Двойной щелчок по полосе разворачивает окно — так же, как
 * в обычной рамке Windows.
 */
export function TitleBar() {
  const t = useT('ru')
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let alive = true
    void window.hub.window.isMaximized().then((value: boolean) => {
      if (alive) setMaximized(value)
    })
    // состояние приходит событием: опрашивать его каждые полсекунды ради
    // одной иконки было бы лишней работой
    const off = window.hub.on('window:maximized', (value) => setMaximized(value))
    return () => {
      alive = false
      off()
    }
  }, [])

  const toggle = () => void window.hub.window.toggleMaximize()

  return (
    <div
      // Отступ только слева: кнопки окна обязаны упираться в правый край и
      // по высоте заполнять полосу целиком — как в обычной рамке Windows.
      // Иначе при наведении на «крестик» справа и по краям проглядывал фон
      // полосы, будто кнопка не дорисована.
      className="titlebar-drag flex h-9 shrink-0 items-center gap-2 border-b bg-background pl-3 pr-0 select-none"
      onDoubleClick={toggle}
    >
      <span className="text-xs font-medium text-muted-foreground">Zapret Hub</span>

      <div className="flex-1" />

      <div className="titlebar-no-drag flex h-full items-stretch">
        <Button
          variant="ghost"
          size="icon"
          className="h-full w-11 rounded-none text-muted-foreground hover:bg-accent"
          onClick={() => void window.hub.window.minimize()}
          aria-label={t('action.minimize')}
        >
          <Minus className="h-3.5 w-3.5" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-full w-11 rounded-none text-muted-foreground hover:bg-accent"
          onClick={toggle}
          aria-label={t(maximized ? 'win.restore' : 'win.maximize')}
          title={t('win.maximize_hint')}
        >
          <Square className={cn('h-3 w-3 transition-transform', maximized && 'scale-90')} />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-full w-11 rounded-none text-muted-foreground hover:bg-destructive hover:text-destructive-foreground"
          onClick={() => void window.hub.window.close()}
          aria-label={t('action.close')}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  )
}
