import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import {
  TOAST_TINT,
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport
} from '@/components/ui/toast'
import { useToast } from '@/hooks/use-toast'
import type { ToastVariant } from '@/hooks/use-toast'

/** Иконка каждого рода сообщения: читается раньше текста. */
const TOAST_ICON = {
  default: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  destructive: XCircle
} as const

const TOAST_ICON_CLASS: Record<ToastVariant, string> = {
  default: 'text-muted-foreground',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive'
}

const PLAIN = 4200
/** С пояснением читать дольше — даём время. */
const WITH_HINT = 6500

/** Единственное место, где всплывающие сообщения превращаются в разметку. */
export function Toaster() {
  const { toasts, dismiss } = useToast()
  return (
    <ToastProvider swipeDirection="right" duration={PLAIN}>
      {toasts.map(({ id, title, description, variant, open }) => {
        const Icon = TOAST_ICON[variant]
        return (
          <Toast
            key={id}
            variant={variant}
            open={open}
            duration={description ? WITH_HINT : PLAIN}
            onOpenChange={(next) => (next ? null : dismiss(id))}
            // Щелчок по самому сообщению убирает его: раньше для этого надо
            // было целиться в крестик, а сообщение часто появляется под курсором
            // и уходит раньше, чем до крестика дотянешься.
            onClick={() => dismiss(id)}
            className="cursor-pointer"
          >
            {/* Оттенок — отдельным слоем под текстом: сама подложка остаётся
                плотной, поэтому сквозь неё ничего не просвечивает. */}
            <span aria-hidden="true" className={`absolute inset-0 -z-10 ${TOAST_TINT[variant]}`} />
            <Icon className={`mt-px h-4 w-4 shrink-0 ${TOAST_ICON_CLASS[variant]}`} />
            <div className="grid gap-1">
              <ToastTitle>{title}</ToastTitle>
              {description ? <ToastDescription>{description}</ToastDescription> : null}
            </div>
            <ToastClose />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}
