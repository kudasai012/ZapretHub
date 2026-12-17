/**
 * Слой IPC: превращает контракт из shared/ в настоящие вызовы.
 *
 * Каждый метод контракта регистрируется здесь один раз. Интерфейс ничего не
 * знает о Node: он зовёт window.hub.config.save(...) и получает ответ —
 * точно так же, как звал бы обычный HTTP-эндпоинт.
 */
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type {
  AppUpdateInfo,
  ComponentKey,
  ComponentVersion,
  DiagnosticsTargetResult,
  ErrorNotice,
  HomeState,
  MainEvents,
  UpdateInfo
} from '@shared/contract'
import { configStore, DEFAULT_DIAG_TARGETS } from './config'
import { logger } from './logger'
import { openInFileManager, resolveZapretDir, uninstallerPath } from './paths'
import { ZapretComponent } from './zapret'
import { TgWsComponent } from './tgws'
import { STATUS_STOPPED } from './procman'
import { checkAll, checkTarget, parseTarget, parseTargets, probeAll, targets } from './diagnostics'
import {
  fixConflicts,
  fixDiscordCache,
  fixWinDivert,
  fixZapretService,
  runSystemChecks,
  type SysFix
} from './sysdiag'
import { pickWinner } from '@shared/scoring'
import {
  checkApp,
  checkComponents,
  componentVersions,
  applyAppUpdate,
  applyComponentUpdate,
  findComponentVersion,
  searchComponentVersions,
  installComponentVersion,
  listComponentVersions,
  reinstallApp,
  removeComponent,
  programUpdateRunning,
  updateCheckFailedOnNetwork,
  listAppReleases
} from './updater'
import type { BrowserId } from './browsers'
import { BROWSER_NAMES, DOH_PROVIDERS, applyBrowsersDoh } from './browsers'
import { enableTcpTimestamps, setAutostart, tcpTimestampsOpt, timestampsOn } from './win32'

export interface Services {
  zapret: ZapretComponent
  tgws: TgWsComponent
}

let services: Services

export function attachServices(next: Services): void {
  services = next
}

/**
 * Проверка обновлений с рассылкой результата в интерфейс.
 *
 * Зовётся и при запуске программы, и по кнопке «Проверить»: если обновление
 * нашлось, интерфейс узнаёт о нём сам и может показать плашку — незачем
 * заставлять человека искать её в настройках.
 */
/**
 * Подпись последнего объявленного набора: «что нового и какой версии».
 *
 * Постоянное слежение зовёт проверку раз в минуту: слать события каждый раз
 * значило бы дёргать интерфейс на ровном месте. Объявляем, только когда
 * набор изменился — нашлось новое, обновились, пропало. Кнопка «Проверить»
 * (force) объявляет всегда: человек ждёт ответа на своё действие.
 */
let announcedSignature = ''

export async function announceUpdates(
  force: boolean
): Promise<{ checked: UpdateInfo[]; versions: ComponentVersion[]; app: AppUpdateInfo | null; networkDown: boolean }> {
  const checked = await checkComponents(services.zapret, services.tgws, force)
  const app = await checkApp(force)
  // «Сети нет вовсе» — особый итог: запуск с ним решает повторить проверку
  // позже, а не смириться до следующего старта программы.
  const networkDown = updateCheckFailedOnNetwork()
  const signature = [...checked.map((info) => `${info.key}@${info.latest}`), app ? `app@${app.latest}` : '']
    .filter(Boolean)
    .join(';')
  if (force || signature !== announcedSignature) {
    announcedSignature = signature
    for (const info of checked) emit('update:available', info)
    if (app) emit('app-update:available', app)
  }
  broadcastAll()
  return { checked, versions: componentVersions(services.zapret, services.tgws), app, networkDown }
}

/** Рассылает событие во все окна. */
export function emit<K extends keyof MainEvents>(channel: K, payload: MainEvents[K]): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(channel, payload)
  }
}

const ok = (reason = ''): { ok: boolean; reason: string } => ({ ok: true, reason })
const fail = (reason: string): { ok: boolean; reason: string } => ({ ok: false, reason })

/**
 * Показывает ошибку в отдельном окне.
 *
 * Тост для этого не годится: он исчезает и не вмещает ни путь, ни стек.
 * Пишем и в журнал — окно закрывают, а запись остаётся.
 */
function notice(
  source: ErrorNotice['source'],
  title: string,
  message: string,
  detail?: string
): void {
  logger.write(`[ошибка/${source}] ${title}: ${message}${detail ? ` (${detail})` : ''}`)
  emit('error:notice', { source, title, message, detail })
}

function componentOf(key: ComponentKey): ZapretComponent | TgWsComponent {
  return key === 'zapret' ? services.zapret : services.tgws
}

/** Снимок главного экрана. */
function homeSnapshot(): HomeState {
  const z = services.zapret.snapshot()
  const t = services.tgws.snapshot()
  return {
    zapret: {
      key: 'zapret',
      status: z.status,
      installed: z.installed,
      version: z.version,
      reason: z.reason
    },
    tgws: { key: 'tgws', status: t.status, installed: t.installed, version: t.version, reason: t.reason },
    zapretState: z,
    tgwsState: t,
    anyRunning: services.zapret.isRunning() || services.tgws.isRunning()
  }
}

/** Оповещает интерфейс об изменении состояния того или иного компонента. */
export function broadcastAll(): void {
  emit('home:state', homeSnapshot())
  emit('zapret:state', services.zapret.snapshot())
  emit('tgws:state', services.tgws.snapshot())
}

// ------------------------------------------------------------ дозорный custom.bat

/**
 * Следит за custom.bat на диске: человек правит стратегию хоть блокнотом,
 * и открытая вкладка «Своя стратегия» должна показать свежий текст сама,
 * без перезахода. Событие несёт полный новый текст — интерфейсу не нужен
 * второй запрос.
 */
let customBatWatcher: fs.FSWatcher | null = null
let customBatTimer: NodeJS.Timeout | null = null

function ensureCustomBatWatch(): void {
  if (customBatWatcher) return
  let dir: string
  try {
    dir = resolveZapretDir()
  } catch {
    return // компонент не установлен — дозорный встанет при следующем зове
  }
  try {
    // Следим за папкой, а не за файлом: блокноты часто сохраняют через
    // «удалить и создать заново», и дозорный за файлом умирал бы на первом
    // же сохранении.
    customBatWatcher = fs.watch(dir, (_event, name) => {
      if (name && path.basename(String(name)).toLowerCase() !== 'custom.bat') return
      // Запись идёт серией событий — ждём, пока блокнот допишет файл.
      if (customBatTimer) clearTimeout(customBatTimer)
      customBatTimer = setTimeout(() => {
        customBatTimer = null
        try {
          const file = path.join(dir, 'custom.bat')
          if (!fs.existsSync(file)) return
          emit('custom:changed', fs.readFileSync(file, 'utf8'))
        } catch {
          /* файл ушёл из-под чтения — следующее событие докинет текст */
        }
      }, 300)
    })
    customBatWatcher.on('error', () => {
      customBatWatcher = null // папку удалили — дозорный встанет заново при зове
    })
  } catch {
    customBatWatcher = null
  }
}

export function registerIpc(): void {
  // Фоновое долечивание фильтра и прочие самостоятельные смены состояния:
  // окна узнают сразу, а не по следующему опросу.
  services.zapret.onChange = () => broadcastAll()
  ensureCustomBatWatch()

  // ---------------------------------------------------------------- конфиг
  ipcMain.handle('config:get', () => configStore.get())
  ipcMain.handle('config:save', (_event, patch: Record<string, unknown>) => {
    const saved = configStore.patch(patch)
    // автозапуск — запись в реестре, поэтому применяем сразу
    if (patch && typeof patch === 'object' && 'autostart' in patch) {
      void setAutostart(saved.autostart.enabled, process.execPath).catch(() => {})
    }
    // Своя стратегия: включают тумблер — custom.bat должен уже лежать в
    // пакете, чтобы и вкладка, и список стратегий увидели его сразу.
    const zapretPatch =
      patch && typeof patch === 'object' ? (patch as { zapret?: Record<string, unknown> }).zapret : undefined
    if (zapretPatch && zapretPatch.customBat === true) {
      try {
        services.zapret.ensureCustomBat()
      } catch {
        /* пакет не установлен — файл появится при установке */
      }
    }
    broadcastAll()
    // Интерфейс мог не быть тем, кто менял настройки: пусть узнает сам.
    emit('config:changed', saved)
    return saved
  })

  // ---------------------------------------------------------------- главная
  ipcMain.handle('home:snapshot', () => homeSnapshot())

  // ---------------------------------------------------------------- zapret
  ipcMain.handle('zapret:snapshot', () => services.zapret.snapshot())

  /**
   * Сохранить конфиг и сказать об этом интерфейсу.
   *
   * Почему отдельный помощник: config:save — не единственный путь, меняющий
   * конфиг. Выбор стратегии, фильтры, цели диагностики и настройки tgws
   * пишут configStore напрямую, и без config:changed остальные окна жили со
   * старой копией: на Главной в проверке стратегии оставалось имя, которое
   * человек сменил минуту назад. Событие здесь — не дубль: оно для тех, кто
   * менял конфиг не своими руками.
   *
   * Нарочно НЕ зовётся из прогона стратегий: тот переключает стратегию
   * временно, на каждом шаге, и интерфейс мигал бы чужими именами.
   */
  const saveConfig = (): void => {
    configStore.save()
    emit('config:changed', configStore.get())
  }

  ipcMain.handle('zapret:setStrategy', (_event, name: string) => {
    // Во время прогона стратегия в конфиге — рабочая переменная прогона:
    // после каждой проверки он пишет туда «прежнюю» и затёр бы этот выбор.
    // Отказываем честно — повторить можно сразу по концу проверки.
    if (sweep.busy) {
      throw new Error('идёт проверка стратегий — выбрать можно по её концу')
    }
    // Имя стратегии — имя .bat-файла в папке пакета, а не путь: «../» в нём
    // читал бы чужие файлы как стратегию.
    if (typeof name !== 'string' || name.includes('\\') || name.includes('/') || !name.toLowerCase().endsWith('.bat')) {
      throw new Error(`недопустимое имя стратегии: ${String(name)}`)
    }
    configStore.get().zapret.strategy = name
    saveConfig()
    const snapshot = services.zapret.snapshot()
    emit('zapret:state', snapshot)
    return snapshot
  })

  ipcMain.handle('zapret:setGameFilter', (_event, patch: Record<string, unknown>) => {
    const z = configStore.get().zapret
    if (typeof patch.mode === 'string') z.gameMode = patch.mode as typeof z.gameMode
    if (typeof patch.tcp === 'string') z.gameTcpRange = patch.tcp
    if (typeof patch.udp === 'string') z.gameUdpRange = patch.udp
    saveConfig()
    const snapshot = services.zapret.snapshot()
    emit('zapret:state', snapshot)
    return snapshot
  })

  ipcMain.handle('zapret:setIpsetMode', (_event, mode: string) => {
    services.zapret.applyIpsetMode(mode)
    saveConfig()
    const snapshot = services.zapret.snapshot()
    emit('zapret:state', snapshot)
    return snapshot
  })

  ipcMain.handle('zapret:setYoutubeWs', (_event, mode: string) => {
    configStore.get().zapret.youtubeWs = mode as never
    services.zapret.applyYoutubeWs(mode)
    saveConfig()
    const snapshot = services.zapret.snapshot()
    emit('zapret:state', snapshot)
    return snapshot
  })

  ipcMain.handle('zapret:lists', () => services.zapret.listFiles())
  ipcMain.handle('zapret:readList', (_event, name: string) => services.zapret.readUserList(name))
  ipcMain.handle('zapret:writeList', (_event, name: string, text: string) => {
    services.zapret.writeUserList(name, text)
    return services.zapret.listFiles()
  })
  ipcMain.handle('zapret:commandLine', (_event, name?: string) => services.zapret.commandLineDisplay(name))
  ipcMain.handle('zapret:readCustomBat', () => {
    ensureCustomBatWatch()
    return services.zapret.readCustomBat()
  })
  ipcMain.handle('zapret:writeCustomBat', (_event, text: string) => {
    services.zapret.writeCustomBat(text)
    // Список стратегий мог пополниться custom.bat — рассказываем интерфейсу.
    const snapshot = services.zapret.snapshot()
    emit('zapret:state', snapshot)
    return snapshot
  })
  ipcMain.handle('zapret:removeService', async () => {
    const removed = await services.zapret.removeService()
    return removed
      ? ok('служба удалена')
      : fail('не удалось удалить службу — возможно, она не установлена')
  })

  // ---------------------------------------------------------------- tgws
  ipcMain.handle('tgws:snapshot', () => services.tgws.snapshot())
  ipcMain.handle('tgws:saveSettings', (_event, patch: Record<string, unknown>) => {
    // Пишем через общий путь: patch прогоняет заплатку через normalize, и
    // числа из полей ввода проходят clampInt. Раньше здесь было присваивание
    // напрямую в объект конфига: NaN из стёртого числового поля ложился в
    // config.json как null, а порт 999999 доживал до перезапуска программы.
    // Неизвестные ключи заплатки normalize отбрасывает сам.
    const saved = configStore.patch({ tgws: patch ?? {} })
    emit('config:changed', saved)
    const snapshot = services.tgws.snapshot()
    emit('tgws:state', snapshot)
    return snapshot
  })

  // ---------------------------------------------------------------- процессы
  // Пока идёт установка обновления программы, обход включать нельзя:
  // поднятый в этот момент winws установщик прибьёт вместе с программой
  // (taskkill), и после обновления фильтр останется занятым — вечное
  // «запускается». Возвращаем отказ, а не тихий запрет: окно сбоя рендерер
  // на «остановлен» не показывает.
  const updatingBlock = (): { ok: boolean; reason: string } | null =>
    programUpdateRunning()
      ? { ok: false, reason: 'обход остановлен: идёт установка обновления программы' }
      : null

  const startOne = async (key: ComponentKey): Promise<{ ok: boolean; reason: string }> => {
    const blocked = updatingBlock()
    if (blocked) {
      emit('toast', { kind: 'warning', text: blocked.reason })
      return blocked
    }
    const component = componentOf(key)
    const result = await component.start()
    broadcastAll()
    // «запуск остановлен» — это не сбой, а чужое действие: человек сам
    // нажал «стоп», пока шёл запуск. Окном с ошибкой это встречать нельзя.
    if (!result.ok && !/остановлен/.test(result.reason)) {
      notice(
        'start',
        key === 'zapret' ? 'Не удалось включить zapret' : 'Не удалось включить TG WS Proxy',
        result.reason || 'причина не названа',
        // В окне показываем и то, что успел сказать сам winws: по одной
        // общей фразе не понять, что именно не так, а строки из журнала
        // сразу называют причину.
        winwsTail(key) || key
      )
      return fail(result.reason)
    }
    // Запуск удался, но с оговоркой: например, winws жив, а фильтр не
    // подтвердил. Провал не показываем — обход работает, — но промолчать
    // про это нельзя, иначе человек будет искать поломку там, где её нет.
    if (result.reason) emit('toast', { kind: 'warning', text: result.reason })
    return ok()
  }

  /** Последние строки winws — их и показываем, когда zapret не поднялся. */
  function winwsTail(key: ComponentKey): string {
    if (key !== 'zapret') return ''
    const lines = services.zapret.outputTail()
    if (lines.length === 0) return ''
    return `winws:\n${lines.join('\n')}`
  }

  ipcMain.handle('process:start', (_event, key: ComponentKey) => startOne(key))
  ipcMain.handle('process:stop', async (_event, key: ComponentKey) => {
    const component = componentOf(key)
    const result = await component.stop()
    broadcastAll()
    return result.ok ? ok() : fail(result.reason)
  })

  // Перезапуск — одна команда, а не stop + start из интерфейса: между двумя
  // вызовами есть окно, куда вклинивается чужое действие, и «перезапуск»
  // молча превращался в «осталось на старой настройке». Здесь остановка и
  // запуск — одно задание очереди компонента, и запуск идёт только после
  // полной остановки с освобождённым фильтром.
  ipcMain.handle('process:restart', async (_event, key: ComponentKey) => {
    const blocked = updatingBlock()
    if (blocked) {
      emit('toast', { kind: 'warning', text: blocked.reason })
      return blocked
    }
    // Во время прогона стратегий или проверки с главной winws занят замерами:
    // перезапуск убьёт его посреди проверки, и результаты станут мусором.
    // Настройка уже записана в конфиг — она применится сама по концу
    // проверки, когда та поднимет обход обратно.
    if (sweep.busy || probeBusy) {
      return fail('идёт проверка — настройка применится по её концу')
    }
    if (key !== 'zapret') {
      const component = componentOf(key)
      const stopped = await component.stop()
      if (!stopped.ok) {
        broadcastAll()
        return fail(stopped.reason)
      }
      return startOne(key)
    }
    const result = await services.zapret.restart()
    broadcastAll()
    if (!result.ok) {
      // «запуск остановлен» — человек сам нажал «стоп» посреди перезапуска:
      // это не сбой, и окном с ошибкой такое встречать нельзя.
      if (!/остановлен/.test(result.reason)) {
        notice('start', 'Не удалось перезапустить zapret', result.reason || 'причина не названа', winwsTail('zapret') || 'zapret')
      }
      return fail(result.reason)
    }
    if (result.reason) emit('toast', { kind: 'warning', text: result.reason })
    return ok()
  })

  ipcMain.handle('process:startAll', async () => {
    const blocked = updatingBlock()
    if (blocked) {
      emit('toast', { kind: 'warning', text: blocked.reason })
      return blocked
    }
    // Только то, что установлено: отсутствующий компонент — это не поломка,
    // и мастер-кнопка не должна ни докачивать его, ни встречать окном
    // «компонент не установлен». Человек мог удалить второй нарочно.
    const anyInstalled = services.zapret.installed() || services.tgws.installed()
    if (!anyInstalled) {
      emit('toast', { kind: 'warning', text: 'Компоненты не установлены — скачайте их на странице «Компоненты»' })
      return fail('компоненты не установлены')
    }
    const z = services.zapret.installed() ? await services.zapret.start() : { ok: true, reason: '' }
    const t = services.tgws.installed() ? await services.tgws.start() : { ok: true, reason: '' }
    broadcastAll()
    if (!z.ok && !/остановлен/.test(z.reason)) notice('start', 'Не удалось включить zapret', z.reason || 'причина не названа', winwsTail('zapret') || 'zapret')
    if (!t.ok) notice('start', 'Не удалось включить TG WS Proxy', t.reason || 'причина не названа', 'tgws')
    const reasons = [z.reason, t.reason].filter(Boolean)
    return z.ok || t.ok ? ok(reasons.join('; ')) : fail(reasons.join('; ') || 'ничего не запустилось')
  })

  ipcMain.handle('process:stopAll', async () => {
    await services.zapret.stop()
    await services.tgws.stop()
    broadcastAll()
    return ok()
  })

  // ---------------------------------------------------------------- диагностика
  ipcMain.handle('diagnostics:targets', () => {
    const configured = configStore.get().zapret.diagTargets
    return configured.length > 0 ? configured : DEFAULT_DIAG_TARGETS
  })

  ipcMain.handle('diagnostics:saveTargets', (_event, lines: string[]) => {
    // Во время прогона цели не меняются: наполовину новый список дал бы
    // наполовину чужие замеры, и итог по стратегиям врал бы. Интерфейс сам
    // запирает правку, это страховка на случай гонки.
    if (sweep.busy || probeBusy) {
      return {
        ok: false,
        reason: 'идёт проверка — цели меняются после её конца',
        targets: configStore.get().zapret.diagTargets
      }
    }
    const cleaned = lines.map((line) => line.trim()).filter((line) => line.length > 0).slice(0, 48)
    // Проверяем до записи: опечатка в цели — это сломанная проверка для всех
    // стратегий, и молча принять её значит показывать человеку неправду.
    const badLines: string[] = []
    const names: string[] = []
    let duplicate = ''
    for (const line of cleaned) {
      const parsed = parseTarget(line)
      if (!parsed) {
        badLines.push(line)
        continue
      }
      const key = parsed.name.toLowerCase()
      if (names.includes(key)) duplicate = parsed.name
      else names.push(key)
    }
    if (badLines.length > 0) {
      return {
        ok: false,
        reason: `не разобрать: ${badLines.slice(0, 2).join('; ')}${badLines.length > 2 ? '…' : ''} — строка должна быть «Имя = https://адрес» или просто адресом`,
        targets: configStore.get().zapret.diagTargets
      }
    }
    if (duplicate) {
      return {
        ok: false,
        reason: `название «${duplicate}» встречается дважды — каждой цели нужно своё имя`,
        targets: configStore.get().zapret.diagTargets
      }
    }
    configStore.get().zapret.diagTargets = cleaned.length > 0 ? cleaned : [...DEFAULT_DIAG_TARGETS]
    saveConfig()
    return { ok: true, reason: '', targets: configStore.get().zapret.diagTargets }
  })

  ipcMain.handle('diagnostics:checkOne', async (_event, line: string) => {
    const parsed = parseTarget(line)
    if (!parsed) {
      return { name: line, address: line, httpOk: false, httpStatus: 0, httpCode: 0, pingOk: false, pingMs: null, error: 'не удалось разобрать цель' }
    }
    return checkTargetSafe(parsed)
  })

  ipcMain.handle('diagnostics:checkAll', async () => {
    try {
      return await checkAll()
    } catch (error) {
      notice('check', 'Проверка сайтов не удалась', error instanceof Error ? error.message : String(error))
      throw error
    }
  })
  ipcMain.handle('diagnostics:probeAll', async () => {
    try {
      return await probeAll()
    } catch (error) {
      notice('check', 'Проверка сайтов не удалась', error instanceof Error ? error.message : String(error))
      throw error
    }
  })

  /**
   * Прогон стратегии.
   *
   * Стратегия проверяется на живой системе, поэтому всё последовательно и с
   * паузами: фильтр WinDivert освобождает ядро не мгновенно.
   */
  ipcMain.handle('diagnostics:testStrategy', async (_event, strategy: string) => {
    // Те же ворота, что у прогона набора: два прогона на одном winws
    // сбивают замеры друг друга.
    if (sweep.busy || probeBusy) {
      throw new Error('идёт проверка — повторите по её концу')
    }
    const previous = configStore.get().zapret.strategy
    const wasRunning = services.zapret.isRunning()

    if (wasRunning) await services.zapret.stop()
    // Стратегия проверки живёт только в памяти и только на время проверки:
    // на диск она не пишется (см. runStrategy — та же логика), а по концу
    // проверки возвращается выбор человека, даже если проверка упала.
    configStore.get().zapret.strategy = strategy

    try {
      const started = await services.zapret.start()
      // Стратегия не поднялась — результат не выкидываем, а показываем причину
      // по каждой цели. Пустой список выглядел как «проверок не было» (0% из 0),
      // хотя проверять было что.
      const results = started.ok ? await checkAll() : failedTargets(started.reason)
      emit('strategy:progress', { strategy, results })

      if (!started.ok) {
        notice(
          'check',
          `Стратегия не запустилась: ${strategy}`,
          started.reason || 'причина не названа'
        )
      }

      emit('strategy:done', { strategy, results })
      broadcastAll()
      return { strategy, status: 'done' as const, results, startedAt: Date.now(), finishedAt: Date.now() }
    } finally {
      // Возвращаем всегда: проверяющий winws гасится, стратегия — снова та,
      // что выбрал человек, и работавший до проверки обход поднимается
      // обратно с ней.
      await services.zapret.stop().catch(() => {})
      configStore.get().zapret.strategy = previous
      // Обход работал до проверки — он должен работать и после: поднимаем
      // его с прежней стратегией, иначе «проверить одну» молча гасила обход.
      if (wasRunning) await services.zapret.start()
      broadcastAll()
    }
  })

  /**
   * Проверка стратегии, выбранной сейчас: для мини-панели на главной.
   *
   * Обход работает — проверяем как есть, ничего не трогая. Обход стоит —
   * поднимаем его на время проверки и возвращаем как было: проверить
   * стратегию, которой ничего не пропущено, нельзя.
   */
  ipcMain.handle('diagnostics:probeCurrent', async () => {
    // Идёт прогон набора в Диагностике — проверка с главной ему мешает:
    // обе гоняют один и тот же winws, и результаты обеих лгут.
    if (sweep.busy) return { ok: false, reason: 'busy', results: [] }
    if (probeBusy) return { ok: false, reason: 'busy', results: [] }
    probeBusy = true
    const wasRunning = services.zapret.isRunning()
    try {
      // Отмены здесь нет нарочно: обрыв посреди замеров путал человека
      // (после «стопа» панель писала «обход стоит») и оставлял поднятый ради
      // проверки winws догорать в фоне. Замеры короткие — добегают до конца.
      if (wasRunning) {
        // Обход уже работает — гасить его нельзя: человек пользуется.
        const results = await checkAll()
        return { ok: true, reason: '', results }
      }
      const started = await services.zapret.start()
      if (!started.ok) {
        return {
          ok: false,
          reason: started.reason || 'обход не запустился',
          results: []
        }
      }
      const results = await checkAll()
      return { ok: true, reason: '', results }
    } finally {
      probeBusy = false
      // Поднимали ради проверки — гасим за собой в любом случае.
      // Свой (работавший) обход не трогаем.
      if (!wasRunning) await services.zapret.stop()
    }
  })

  /** Идёт ли прогон прямо сейчас: по этому ответу экран не запускает второй. */
  ipcMain.handle('diagnostics:status', () => ({
    busy: sweep.busy,
    strategy: sweep.strategy,
    done: sweep.done,
    total: sweep.total
  }))

  /** Идёт ли проверка с главной: по этому ответу кнопки Диагностики не запускают вторую работу над тем же winws. */
  ipcMain.handle('diagnostics:probeStatus', () => ({ busy: probeBusy }))

  /**
   * Остановить прогон. Резко, а не «добежит текущая стратегия»: сигнал стопа
   * прерывает ожидания между фазами, а проверяющий winws гасим сразу — висячие
   * проверки сайтов падают мгновенно, а не по таймауту. Стратегии, до которых
   * прогон не дошёл (и прерванная), остаются «не проверено».
   */
  ipcMain.handle('diagnostics:stop', () => {
    if (!sweep.busy) return { ok: false, reason: 'прогон не идёт' }
    sweep.stop = true
    sweep.cancel?.()
    void services.zapret.stop()
    return { ok: true, reason: '' }
  })

  /**
   * Прогон набора стратегий.
   *
   * Пустой набор — значит «все»: набор выбирают галочками, а галочки можно и
   * не трогать.
   */
  ipcMain.handle(
    'diagnostics:runQueue',
    async (_event, names: string[]) => {
      if (sweep.busy || probeBusy) {
        // probeBusy — с главной идёт проверка текущей стратегии: она
        // поднимает winws, и прогон набора сейчас сбил бы её с толку.
        return { busy: true, winner: null, applied: false, results: {} }
      }
      const all = services.zapret.snapshot().strategies
      const queue = names.length > 0 ? names.filter((name) => all.includes(name)) : all
      if (queue.length === 0) {
        return { busy: false, winner: null, applied: false, results: {} }
      }

      sweep.busy = true
      sweep.stop = false
      sweep.done = 0
      sweep.total = queue.length
      // Сигнал «стоп»: его ждут долгие фазы прогона (проверка сайтов), чтобы
      // остановка резала их на месте, а не ждала конца стратегии.
      let cancelSignal: () => void = () => {}
      const stopSignal = new Promise<void>((resolve) => {
        cancelSignal = resolve
      })
      sweep.cancel = () => cancelSignal()
      // Работал ли обход до прогона: прогон гасит winws на каждой стратегии,
      // и раньше после него обход просто оставался погашенным, а победитель
      // лежал в конфиге мимо работающего обхода — на экране одно имя,
      // работает другое. Теперь работающий обход переживает прогон: в конце
      // поднимаем его снова, уже с победившей стратегией.
      const wasRunning = services.zapret.isRunning()
      const results: Record<string, DiagnosticsTargetResult[]> = {}

      try {
        for (const strategy of queue) {
          if (sweep.stop) break
          sweep.strategy = strategy
          sweepProgress()
          const run = await runStrategy(strategy, stopSignal)
          // Прерванная посреди стратегия результата не получает: строка так и
          // остаётся «не проверено» — честнее, чем половина замеров.
          if (run.aborted) break
          results[strategy] = run.results
          emit('strategy:progress', { strategy, results: run.results })
          emit('strategy:done', { strategy, results: run.results })
          sweep.done += 1
          sweepProgress()
          if (sweep.stop) break
        }

        // Остановленный прогон победителя не выбирает: предлагать итог по
        // половине набора — значит врать про «лучшую».
        const winner = sweep.stop ? null : pickWinner(results, queue)
        // Победителя больше не применяем молча. Смена стратегии перезапускает
        // работающий обход, а такое — только с ведома человека: интерфейс
        // покажет диалог «применить лучшую стратегию?» и применит её сам
        // (setStrategy + атомарный перезапуск), если человек согласится.
        // Конфиг здесь и так держит прежнюю стратегию: runStrategy вернул её
        // после каждой проверки.
        const applied = false
        // Обход работал до прогона — он должен работать и после: поднимаем
        // его с прежней стратегией. Тогда надпись в интерфейсе и работающий
        // winws снова про одно и то же.
        if (wasRunning) {
          await services.zapret.start()
        }
        emit('diagnostics:done', { winner, applied, results })
        broadcastAll()
        return { busy: false, winner, applied, results }
      } finally {
        sweep.busy = false
        sweep.strategy = null
        sweep.stop = false
        sweep.done = 0
        sweep.total = 0
      }
    }
  )

  // ---------------------------------------------------------------- обновления

  /**
   * Проверка обновлений с рассылкой результата в интерфейс.
   *
   * Зовётся и при запуске программы, и по кнопке «Проверить»: если обновление
   * нашлось, интерфейс узнаёт о нём сам и может показать плашку — незачем
   * заставлять человека искать её в настройках.
   */
  ipcMain.handle('updates:announce', (_event, force: boolean) => announceUpdates(force))
  ipcMain.handle('sysdiag:run', async () => {
    try {
      return await runSystemChecks()
    } catch (error) {
      logger.write(`[ipc] диагностика системы не удалась: ${String(error)}`)
      return []
    }
  })

  ipcMain.handle('sysdiag:fix', async (_event, id: SysFix, option?: string) => {
    const fixes: Record<SysFix, (option?: string) => Promise<{ ok: boolean; message: string }>> = {
      windivert: fixWinDivert,
      conflicts: fixConflicts,
      'zapret-service': fixZapretService,
      timestamps: async () => {
        await enableTcpTimestamps()
        // перечитываем систему, а не верим вспомогательной функции: именно из-за
        // веры ей программа раньше рапортовала «починено» там, где ничего не вышло
        const on = timestampsOn(await tcpTimestampsOpt())
        return on
          ? { ok: true, message: 'TCP-метки времени включены' }
          : { ok: false, message: 'Включить метки времени не удалось' }
      },
      discord: fixDiscordCache,
      // Зашифрованный DNS в браузерах. option — id провайдера или 'off'.
      doh: async (option?: string) => {
        if (!option) return { ok: false, message: 'Провайдер не выбран' }
        const preset = DOH_PROVIDERS.find((item) => item.id === option)
        if (option !== 'off' && !preset) return { ok: false, message: 'Провайдер не выбран' }
        const provider = preset ? preset.url : null
        const applied = await applyBrowsersDoh(provider)
        const names = (ids: BrowserId[]) => ids.map((id) => BROWSER_NAMES[id]).join(', ')
        const parts: string[] = []
        if (applied.done.length > 0) {
          parts.push(provider ? `Включено: ${names(applied.done)}` : `Выключено: ${names(applied.done)}`)
        }
        if (applied.unconfirmed.length > 0) {
          // Яндекс Браузер сам подменяет DNS: настройку мы записали, а принял
          // он её или нет — из реестра не видно. Об этом и говорим.
          parts.push(
            `${names(applied.unconfirmed)}: настройка записана, но браузер ведёт DNS сам и мог её не принять — проверьте browser://policy`
          )
        }
        if (applied.busy.length > 0) {
          parts.push(`закройте и повторите: ${names(applied.busy)}`)
        }
        if (applied.failed.length > 0) {
          parts.push(`не вышло: ${names(applied.failed)}`)
        }
        return {
          ok: applied.failed.length === 0,
          message: parts.join('; ') || 'Браузеров с такой настройкой не найдено'
        }
      }
    }
    const fix = fixes[id]
    if (!fix) return { ok: false, message: `неизвестная починка: ${id}` }
    try {
      return await fix(option)
    } catch (error) {
      return { ok: false, message: String(error) }
    }
  })

  ipcMain.handle('updates:check', async (_event, force: boolean, quiet?: boolean) => {
    try {
      const found = await checkComponents(services.zapret, services.tgws, force)
      for (const info of found) emit('update:available', info)
      broadcastAll()
      return { checked: found, versions: componentVersions(services.zapret, services.tgws) }
    } catch (error) {
      // Сеть может отвалиться в любую секунду, и это не сбой программы.
      // Фоновая проверка при запуске об этом молчит — человек её не просил,
      // окном с «не удалось связаться» встречать вход нельзя. Кнопку
      // «проверить» нажимали руками — там честно говорим, что не вышло.
      if (!quiet) {
        notice(
          'update',
          'Не удалось проверить обновления',
          error instanceof Error ? error.message : String(error),
          'github.com'
        )
        throw error
      }
      // Тихая проверка всё равно отвечает, что известно: версия с диска есть
      // в любом случае, а свежая помечена «не удалось узнать».
      return { checked: [], versions: componentVersions(services.zapret, services.tgws) }
    }
  })

  ipcMain.handle('updates:versions', (_event, key: ComponentKey, page?: number) =>
    listComponentVersions(key, typeof page === 'number' && page > 0 ? page : 1)
  )

  ipcMain.handle('updates:findVersion', (_event, key: ComponentKey, tag: string) =>
    findComponentVersion(key, String(tag ?? ''))
  )

  ipcMain.handle('updates:searchVersions', (_event, key: ComponentKey, query: string) =>
    searchComponentVersions(key, String(query ?? ''))
  )

  ipcMain.handle('updates:installVersion', async (_event, key: ComponentKey, tag: string) => {
    if (key !== 'zapret' && key !== 'tgws') return { ok: false, message: 'неизвестный компонент' }
    // Посреди проверки стратегий пакет менять нельзя: пробный winws запущен
    // из этой же папки и держит её файлы — распаковка разорвётся наполовину.
    if (sweep.busy || probeBusy) return { ok: false, message: 'сначала остановите проверку стратегий' }
    const result = await installComponentVersion(key, tag, services.zapret, services.tgws)
    if (!result.ok) notice('update', `Не удалось установить версию: ${key}`, result.message)
    broadcastAll()
    return result
  })

  ipcMain.handle('updates:remove', async (_event, key: ComponentKey) => {
    // Ключ приходит извне: любое значение, кроме двух известных, — не «tgws
    // по умолчанию», а отказ, иначе опечатка в вызове стёрла бы чужой компонент.
    if (key !== 'zapret' && key !== 'tgws') return { ok: false, message: 'неизвестный компонент' }
    // Посреди проверки стратегий папку стирать нельзя: пробный winws запущен
    // из неё и держит файлы — стирание разорвётся наполовину.
    if (sweep.busy || probeBusy) return { ok: false, message: 'сначала остановите проверку стратегий' }
    // Стоп — внутри removeComponent: сначала гасим процесс, потом стираем
    // папку, иначе winws держал бы свои файлы и стирание падало наполовину.
    const result = await removeComponent(key, services.zapret, services.tgws)
    if (result.ok) {
      broadcastAll()
    } else {
      notice('update', `Не удалось удалить: ${key}`, result.message)
    }
    return result
  })

  ipcMain.handle('updates:apply', async (_event, key: ComponentKey) => {
    const result = await applyComponentUpdate(key, services.zapret, services.tgws)
    if (result.ok) {
      broadcastAll()
    } else {
      notice('update', `Не удалось обновить: ${key}`, result.message)
    }
    return result
  })

  ipcMain.handle('app-update:check', async (_event, force: boolean) => {
    const info = await checkApp(force)
    if (info) emit('app-update:available', info)
    return { available: info !== null, info }
  })

  ipcMain.handle('app-update:releases', async () => listAppReleases())

  ipcMain.handle('app-update:apply', async () => {
    // Обходы гасит сама установка (applyAppUpdate) до запуска установщика —
    // убитый установщиком на ходу winws оставляет фильтр занятым, и после
    // обновления обход не поднимается. Здесь только передаём компоненты.
    const result = await applyAppUpdate(services.zapret, services.tgws)
    if (result.ok) broadcastAll()
    return result
  })

  // ---------------------------------------------------------------- прочее
  ipcMain.handle('shell:openPath', async (_event, target: 'components' | 'logs' | 'zapret') => {
    // Про успех молчим: открывшееся окно проводника — уже ответ, а всплывающее
    // «папка открыта» только отвлекало. Про отказ говорит интерфейс: он знает,
    // какая кнопка нажата, и показывает окно ошибки там же.
    const opened = await openInFileManager(target)
    return opened
  })

  ipcMain.handle('shell:openUrl', async (_event, url: string) => {
    // tg:// тоже пускаем: ссылка на прокси открывает сам Telegram, а не браузер
    if (!/^(https?:|tg:\/\/)/i.test(url)) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })

  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle('window:close', (event) => {
    // Крестик нарисован в интерфейсе, но закрытие окна всегда значит одно и то
    // же — что бы его ни попросило: крестик, список окон по Alt+Tab или
    // панель задач. Разбирается с этим обработчик закрытия окна.
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.handle('window:isMaximized', (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false
  })

  ipcMain.handle('window:toggleMaximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    emit('window:maximized', window.isMaximized())
  })

  // ---------------------------------------------------------------- программа
  ipcMain.handle('app:version', () => app.getVersion())

  /**
   * Перезапуск программы.
   *
   * Конфиг зовущая сторона сохраняет до вызова. Дальше app.relaunch() ставит
   * новый экземпляр в очередь, а app.exit() гасит текущий — именно exit, а не
   * quit: quit мог бы уйти в обработчик before-quit и повиснуть.
   *
   * Дозорные снимаем до перезапуска: перезапуск — это не выход, обходы должны
   * продолжать работать, пока новый экземпляр не подхватит их. Иначе дозорный
   * принял бы исчезновение программы за аварию и погасил обходы.
   */
  ipcMain.handle('app:restart', async () => {
    logger.write('[hub] перезапуск по просьбе интерфейса')
    // Обходы гасим штатно, а не бросаем на дозорного: мгновенный выход из
    // программы с живым winws встречался чиновнику службы драйвера посреди
    // её остановки — служба застревала «запускается», и фильтр был занят,
    // пока человек не перезагрузится. Это тот же сценарий, что с
    // установщиком обновлений.
    await services?.zapret?.stop()
    await services?.tgws?.stop()
    services?.zapret?.releaseGuardian()
    services?.tgws?.releaseGuardian()
    app.relaunch()
    app.exit(0)
  })

  /**
   * Удаление программы.
   *
   * Кнопка есть всегда, но работает только у копии, поставленной установщиком:
   * у запущенной из исходников деинсталлятора нет, и человеку об этом говорят
   * прямо, а не подсовывают кнопку, которая ничего не делает.
   */
  // Причину отдаём вместе с ответом: когда кнопка «Удалить программу» серая,
  // человек должен понимать почему, а не гадать, сломалось или так надо.
  ipcMain.handle('app:uninstallInfo', () => uninstallerPath())

  /**
   * Переустановка программы той же версией.
   *
   * Программа закрывается сама: exe занят, пока она работает, поэтому ставит
   * всегда установщик. Поднимает её тот же сторож, что и после обновления,
   * поэтому окно перехода человек увидит и здесь.
   */
  ipcMain.handle('app:reinstall', async () => {
    logger.write('[hub] переустановка программы по просьбе интерфейса')
    const result = await reinstallApp(services.zapret, services.tgws)
    logger.write(
      `[hub] переустановка: ${result.kind}, ${result.ok ? 'удалось' : 'не удалось'} — ${result.message}`
    )
    return result
  })

  ipcMain.handle('app:uninstall', async () => {
    const found = uninstallerPath()
    const target = found.path
    if (!target) return { ok: false, reason: found.reason || 'деинсталлятор не найден' }
    logger.write('[hub] удаление программы: ' + target)
    try {
      // Отсоединённо: деинсталлятор живёт своей жизнью, программа уже уходит.
      spawn(target, [], { detached: true, stdio: 'ignore' }).unref()
    } catch (error) {
      return { ok: false, reason: String(error) }
    }
    // Закрываемся чуть погодя: иначе деинсталлятор первым делом спросит,
    // закрыть ли запущенную программу, и человек увидит лишний вопрос.
    setTimeout(() => {
      void (async () => {
        // Удаление убирает за собой всё: папки компонентов сейчас сотрёт
        // деинсталлятор, и работающий winws не дал бы этого сделать — а сам
        // остался бы гонять трафик без всякой программы. Службу пакета
        // снимаем тоже: иначе она осталась бы ссылкой на стёртые файлы.
        try {
          await Promise.all([services?.zapret?.stop(), services?.tgws?.stop()])
          await services?.zapret?.removeService()
        } catch {
          /* уходим в любом случае: деинсталлятор ждёт */
        }
        app.quit()
      })()
    }, 900)
    return { ok: true, reason: target }
  })

  logger.write('[hub] IPC зарегистрирован')
}

/** Результат «проверять нечего, стратегия не встала» — по каждой цели. */
function failedTargets(reason: string): DiagnosticsTargetResult[] {
  return targets().map((target) => ({
    name: target.name,
    address: target.address,
    httpOk: false,
    httpStatus: 0,
    httpCode: 0,
    pingOk: false,
    pingMs: null,
    error: `стратегия не запустилась: ${reason}`
  }))
}

/**
 * Прогон набора стратегий — в главном процессе.
 *
 * Раньше очередь перебирала интерфейс, и это ломалось двумя способами. Уходишь
 * с раздела диагностики — прогон обрывался на середине, и узнать, какая
 * стратегия лучше, было нельзя. Возвращаешься — прогона как будто и не было,
 * и человек нажимал «Прогнать» ещё раз, получая второй обход поверх первого.
 *
 * Теперь очередь живёт здесь: её не видно на экране, но её не видно и в
 * переходах между разделами. Ход дела приходит событиями, интерфейс только
 * показывает; остановить прогон можно кнопкой.
 */
// Проверка с главной (probeCurrent) — тоже прогон: она поднимает winws и
// меряет цели. Две проверки одновременно делят один winws и путают друг
// друга, поэтому действует одно правило: занято — отвечаем «занято».
let probeBusy = false

const sweep = {
  busy: false,
  /** Какую стратегию проверяем прямо сейчас. */
  strategy: null as string | null,
  done: 0,
  total: 0,
  /** Попросили остановиться: прерываемся на месте, текущая стратегия обрывается. */
  stop: false,
  cancel: null as (() => void) | null
}

/**
 * Прогон одной стратегии: поднять winws, проверить сайты, погасить, вернуть
 * прежнюю стратегию на место.
 *
 * Возвращает результаты проверок и признак, удалось ли запуститься.
 */
async function runStrategy(
  strategy: string,
  stopSignal: Promise<void>
): Promise<{
  results: DiagnosticsTargetResult[]
  started: boolean
  reason: string
  /** Прогон остановили посреди стратегии: результата нет, строка «не проверено». */
  aborted: boolean
}> {
  const previous = configStore.get().zapret.strategy
  const wasRunning = services.zapret.isRunning()

  if (wasRunning) await services.zapret.stop()
  if (sweep.stop) return { results: [], started: false, reason: '', aborted: true }
  // Стратегия проверки — не выбор человека, поэтому в конфиг на диск она НЕ
  // пишется: только в память, откуда её читает запуск winws. Раньше она
  // сохранялась — и падение или снятие программы посреди проверки оставляло
  // в config.json проверявшийся ALT: обход «сам» ехал на нём при следующем
  // запуске, хотя человек его не выбирал.
  configStore.get().zapret.strategy = strategy

  try {
    const started = await services.zapret.start()
    // Проверка сайтов — самая длинная фаза: её и режет стоп. Прилетел сигнал —
    // замеры выкидываем, они оборвались на середине и врать ими нельзя.
    let results: DiagnosticsTargetResult[] | null
    if (sweep.stop) {
      results = null
    } else if (started.ok) {
      results = await Promise.race([checkAll(), stopSignal.then(() => null)])
    } else {
      // Стратегия не поднялась — результат не выкидываем, а показываем причину
      // по каждой цели. Пустой список выглядел как «проверок не было» (0% из 0),
      // хотя проверять было что.
      results = failedTargets(started.reason)
    }
    const aborted = results === null

    if (!started.ok && !aborted) {
      notice('check', `Стратегия не запустилась: ${strategy}`, started.reason || 'причина не названа')
    }

    return { results: results ?? [], started: started.ok, reason: started.reason, aborted }
  } finally {
    // Возвращаем всегда — и после удачи, и после ошибки: проверяющий winws
    // гасится за собой, а стратегия в конфиге снова та, что выбрал человек.
    await services.zapret.stop().catch(() => {})
    configStore.get().zapret.strategy = previous
  }
}

/** Ход прогона: одна стратегия проверена, идёт следующая. */
function sweepProgress(): void {
  emit('diagnostics:progress', {
    strategy: sweep.strategy ?? '',
    done: sweep.done,
    total: sweep.total
  })
}

/** Проверка цели с защитой от необработанного отказа. */
async function checkTargetSafe(parsed: ReturnType<typeof parseTarget>): Promise<Awaited<ReturnType<typeof checkAll>>[number]> {
  if (!parsed) {
    return { name: '', address: '', httpOk: null, httpStatus: 0, httpCode: 0, pingOk: null, pingMs: null, error: 'пустая цель' }
  }
  try {
    return await checkTarget(parsed)
  } catch (error) {
    return {
      name: parsed.name,
      address: parsed.address,
      httpOk: false,
      httpStatus: 0,
      httpCode: 0,
      pingOk: false,
      pingMs: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export { STATUS_STOPPED, parseTargets }
