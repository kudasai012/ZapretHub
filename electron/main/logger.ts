/**
 * Журнал программы.
 *
 * Пишет в data/logs/hub.log с ротацией по размеру: два файла по 2 МБ, иначе
 * при постоянно работающем winws лог за вечер разрастается до сотен
 * мегабайт и занимает весь диск.
 */
import fs from 'node:fs'
import path from 'node:path'
import { HUB_LOG_FILE, LOGS_DIR } from './paths'

const MAX_LOG_BYTES = 2 * 1024 * 1024
const LOG_BACKUPS = 2

/**
 * Предел для журналов компонентов.
 *
 * Вывод winws льётся непрерывно, и за несколько дней без обрезки файл
 * вырастает до сотен мегабайт: он лежит в папке программы, занимает диск и
 * не открывается ни одним блокнотом.
 */
/**
 * Предел для журнала компонента, после которого он обрезается с хвоста:
 * старое выкидывается, свежее остаётся. Это не ротация: отдельного файла
 * zapret.log.1 больше нет — второй файл только путал: в нём оказывалось как
 * раз то, за чем человек открывал журнал.
 */
const MAX_COMPONENT_BYTES = 2 * 1024 * 1024
const KEEP_COMPONENT_BYTES = MAX_COMPONENT_BYTES / 2

export class Logger {
  private readonly file: string

  constructor(file: string = HUB_LOG_FILE) {
    this.file = file
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
    } catch {
      /* папку создаст первая запись */
    }
  }

  /** Дописывает строку с отметкой времени. */
  write(line: string): void {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19)
    try {
      this.rotateIfNeeded()
      fs.appendFileSync(this.file, `[${stamp}] ${line}\n`, 'utf8')
    } catch {
      /* журнал не должен ронять программу */
    }
  }

  /** Дописывает строку в отдельный файл внутри logs/. */
  writeTo(name: string, line: string): void {
    try {
      const target = path.join(LOGS_DIR, name)
      this.trimComponent(target)
      fs.appendFileSync(target, `${line}\n`, 'utf8')
    } catch {
      /* см. выше */
    }
  }

  /**
   * Держит журнал компонента в пределах MAX_COMPONENT_BYTES без второго
   * файла: перерос — первая половина выкидывается, важное (свежее) остаётся
   * на том же месте, в том же zapret.log.
   *
   * Пара рядом лежащих zapret.log и zapret.log.1 ничего, кроме вопроса «а
   * куда смотреть», не давала: нужная строка была то в одном, то в другом.
   * Раньше обрезка шла от начала сессии, и остаться без свежего журнала было
   * нельзя — только без старого.
   */
  private trimComponent(target: string): void {
    try {
      if (!fs.existsSync(target)) return
      if (fs.statSync(target).size <= MAX_COMPONENT_BYTES) return
      const whole = fs.readFileSync(target, 'utf8')
      // Обрезаем по границе строки: половина строки в начале файла читается
      // как битая запись и сбивает с толку.
      const cut = whole.slice(-KEEP_COMPONENT_BYTES)
      const firstBreak = cut.indexOf('\n')
      fs.writeFileSync(target, cut.slice(firstBreak < 0 ? 0 : firstBreak + 1), 'utf8')
    } catch {
      /* не смогли — пишем дальше, файл просто ещё подрастёт */
    }
  }

  /**
   * Обрезает файл, если он перерос предел.
   *
   * Проверка по размеру, а не по дате: журнал компонента может набрать
   * предел за вечер, а может не набрать его за месяц — человеку важно, чтобы
   * файл открывался, а не чтобы он был свежим.
   */
  private rotate(target: string, maxBytes: number, backups: number): void {
    try {
      if (!fs.existsSync(target)) return
      if (fs.statSync(target).size <= maxBytes) return
      // Самую старую копию выбрасываем: она всё равно за пределами счёта.
      fs.rmSync(`${target}.${backups + 1}`, { force: true })
      for (let i = backups; i > 0; i -= 1) {
        const src = `${target}.${i}`
        if (!fs.existsSync(src)) continue
        fs.renameSync(src, `${target}.${i + 1}`)
      }
      fs.renameSync(target, `${target}.1`)
    } catch {
      /* не смогли — пишем дальше в тот же файл */
    }
  }

  private rotateIfNeeded(): void {
    this.rotate(this.file, MAX_LOG_BYTES, LOG_BACKUPS)
  }
}

export const logger = new Logger()
