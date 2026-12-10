/**
 * Поиск по тексту поля (Ctrl+F): чистая логика без DOM, чтобы проверялась
 * на стенде отдельно от интерфейса.
 *
 * Поведение — как в блокнотах: без учёта регистра, совпадения не
 * перекрываются («аа» в «аааа» — два совпадения, а не три), переход по
 * кругу — после последнего снова первое.
 */

export interface FindMatch {
  start: number
  end: number
}

/** Все совпадения запроса в тексте, по порядку. Пустой запрос — пусто. */
export function findMatches(text: string, query: string): FindMatch[] {
  if (!query) return []
  const hay = text.toLowerCase()
  const needle = query.toLowerCase()
  const out: FindMatch[] = []
  let from = 0
  while (from + needle.length <= hay.length) {
    const at = hay.indexOf(needle, from)
    if (at === -1) break
    out.push({ start: at, end: at + needle.length })
    from = at + needle.length
  }
  return out
}

/**
 * Шаг по совпадениям: direction 1 — к следующему, -1 — к предыдущему.
 * Круговой обход: за последним снова первое, перед первым — последнее.
 * Совпадений нет — «-1» («ничего не выбрано»).
 */
export function stepMatch(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return -1
  if (current < 0 || current >= total) return direction === 1 ? 0 : total - 1
  return (current + direction + total) % total
}
