/**
 * Сравнение версий: «1.10.2» больше «1.9.3».
 *
 * Живёт в shared: сравнивает и главный процесс (поиск обновлений), и
 * интерфейс (кнопка «Ещё изменения» отбирает пропущенные выпуски).
 */
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.\-+]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  const pb = b.replace(/^v/, '').split(/[.\-+]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part))
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i += 1) {
    const x = pa[i] ?? 0
    const y = pb[i] ?? 0
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
      continue
    }
    const sx = String(x)
    const sy = String(y)
    if (sx !== sy) return sx < sy ? -1 : 1
  }
  return 0
}
