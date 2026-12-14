/**
 * Главный процесс: окно, запуск, трей, жизненный цикл.
 *
 * Программа всегда работает с повышением прав — winws.exe требует WinDivert,
 * а без администратора он не стартует. Поэтому при запуске проверяем права и,
 * если их нет, просим пользователя подняться через UAC.
 */
import { app, BrowserWindow, Menu, Tray, nativeImage, screen, shell, ipcMain } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { configStore, tmpDir } from './config'
import { ensureDirs, BASE_DIR, APP_DIR_NAME, DATA_ROOT } from './paths'
import { logger } from './logger'
import { pollPeriodMs } from './performance'
import { reinstalled, takeUpdateFlag, updatedFrom, updateSplashHtml } from './updated'
import { ZapretComponent } from './zapret'
import { TgWsComponent } from './tgws'
import { announceUpdates, attachServices, broadcastAll, emit, registerIpc } from './ipc'
import {
  isAdmin,
  LOGIN_ARG,
  openWindowToShell,
  relaunchElevated,
  relaunchViaTask,
  autostartDisabledExternally,
  autostartEnabled,
  setAutostart,
  startedAtLogin,
  warmUpJobHelper,
  killOrphanGuardians
} from './win32'
import { programUpdateRunning } from './updater'

// Один экземпляр на машину: две копии Hub дрались бы за один и тот же
// фильтр WinDivert, и вторая просто не запустилась бы.
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let zapret: ZapretComponent
let tgws: TgWsComponent
/** Программа выходит по-настоящему: свои обходы она уже погасила. */
let quitting = false
/** Система завершает работу или пользователь выходит из Windows. */
let sessionEnding = false

const devServerUrl = process.env.ELECTRON_RENDERER_URL

/**
 * Создаём окно.
 *
 * `showNow` — окно просят показать сразу: так бывает, когда человек щёлкает по
 * иконке в трее, а окна нет (см. showWindow). Обычный запуск решает сам: при
 * входе в Windows окно не показывается.
 */
function createWindow(showNow = false): void {
  /**
   * Размер окна по умолчанию: главная должна помещаться целиком.
   *
   * С результатами проверки стратегии страница выходит на ~880 px, и при
   * прежних 860 px человек получал полосу прокрутки сразу после открытия —
   * хотя кнопок на экране прибавилось всего одна. Расти выше экрана нельзя:
   * на ноутбуке с 768 px по вертикали окно уехало бы за край, поэтому
   *поэтому опираемся на рабочую область экрана.
   */
  const area = screen.getPrimaryDisplay().workAreaSize
  const startWidth = Math.min(1240, Math.max(980, area.width - 40))
  const startHeight = Math.min(980, Math.max(700, area.height - 40))

  mainWindow = new BrowserWindow({
    width: startWidth,
    height: startHeight,
    minWidth: 980,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: '#09090b',
    title: APP_DIR_NAME,
    icon: windowIconPath(),
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      // devtools полезны и в собранной программе: в них видно журнал и сеть
      devTools: true
    }
  })

  // Развёрнуто окно или нет — состояние нужно интерфейсу, чтобы кнопка в
  // верхней полосе показывала «развернуть» или «восстановить». Событие, а не
  // опрос: опрос ради одной иконки — лишняя работа.
  // Окно больше не живёт от запуска до выхода: уходя в трей, оно
  // уничтожается по-настоящему (см. обработчик закрытия), и программа
  // продолжает работать без единого окна — только с иконкой в трее.
  mainWindow.on('closed', () => {
    mainWindow = null
    logger.write('[hub] окно закрыто, программа осталась в трее')
  })

  mainWindow.on('maximize', () => broadcastWindowState(mainWindow))
  mainWindow.on('unmaximize', () => broadcastWindowState(mainWindow))
  refreshOnShow(mainWindow)

  mainWindow.on('ready-to-show', () => {
    if (!mainWindow) return
    if (showNow) {
      mainWindow.show()
      mainWindow.focus()
      return
    }
    // «Запускать свёрнутым» — про окно, а не про способ запуска: человек
    // включил эту настройку и ждёт, что программа поднимется в трей и молча
    // начнёт работать. Раньше окно показывалось всегда, если программа
    // запущена руками, а не автозапуском Windows.
    //
    // Тот же смысл у ключа --tray: его пишет в реестр автозапуск (см.
    // setAutostart), и раньше программа его не замечала — при входе в Windows
    // окно открывалось само, хотя автозапуску велено подняться в трей.
    if (startedAtLogin()) {
      // Сюда попадаем только при входе в Windows: автозапуск поднимает
      // программу в трей, и окно на экране появляться не должно.
      logger.write(`[hub] вход в Windows (${LOGIN_ARG}): окно не показываем`)
      return
    }
    mainWindow.show()
  })

  /**
   * Закрытие окна — крестиком, из списка окон по Alt+Tab, с панели задач.
   *
   * Пока окно прятали (preventDefault + hide), программа гибла: окно оставалось
   * живым, только невидимым, и Windows считала, что её просьбу закрыть
   * проигнорировали. Список окон, панель задач и «Просмотр задач» закрывают
   * окна через EndTask — он сначала просит вежливо (WM_CLOSE), а если окно на
   * месте, снимает задачу: процесс убивают без всякого выхода, обходы остаются
   * работать, а при следующем запуске обход не включается — фильтр WinDivert
   * занят прежней копией winws. Прятать окно значило подставляться под эту
   * расправу.
   *
   * Поэтому в трей окно уходит по-настоящему: закрытие не перехватываем, окно
   * уничтожается, и просьба Windows оказывается исполненной — снимать задачу
   * не за что. Программа при этом не выходит: Electron не закрывается сам по
   * гибели окна, а `app.quit()` здесь не вызывается. Остаётся иконка в трее,
   * обходы продолжают работать, а окно создаётся заново, когда человек его
   * попросит (showWindow).
   *
   * Исключение одно — завершение работы Windows или выход пользователя: тут
   * система ждёт настоящего выхода, и программа закрывается полностью.
   */
  mainWindow.on('close', (event) => {
    if (quitting) return
    const settings = configStore.get().general
    if (!sessionEnding && settings.minimizeToTray) {
      // Ничего не перехватываем: окно должно исчезнуть с экрана по-настоящему,
      // а программа — остаться работать в трее.
      logger.write('[hub] закрытие окна: уходим в трей')
      return
    }
    event.preventDefault()
    quitting = true
    // Окно убираем с экрана сразу, до остановки компонентов.
    //
    // Остановка — не миг: пока гасится winws.exe со всем деревом, проходят
    // секунды. Раньше окно всё это время оставалось на экране, и Windows
    // видела живое окно, которое не закрывается: программа объявлялась
    // «не отвечающей», а следующим шагом ей снимали задачу. Снятая задача —
    // это гибель программы без всякого выхода: компоненты остаются работать, а
    // при следующем запуске обход не включается, потому что фильтр WinDivert
    // занят прежней копией winws. Спрятанное окно такой подсказки не вызывает,
    // а выход при этом остаётся настоящим: программа закрывается, а не
    // прячется в трей.
    mainWindow?.hide()
    void (async () => {
      try {
        // Выход гасит обходы всегда: программа закрыта — хозяина у winws
        // нет, и висеть в системе без управления ему незачем. Оставить обход
        // работающим можно, свернув окно в трей (настройка выше).
        await stopAllSafely()
      } catch (error) {
        logger.write(`[hub] выход: остановка не удалась — ${String(error)}`)
      } finally {
        // Выход — в finally: окно уже спрятано, и если остановка сорвётся,
        // программа не останется невидимым процессом без всякого выхода.
        app.quit()
      }
    })()
  })

  /**
   * Завершение работы Windows или выход пользователя.
   *
   * В этот момент сворачиваться в трей нельзя: система ждёт, что программа
   * выйдет, и убьёт её сама, не дождавшись. Выходим сами — так обходы погаснут
   * по правилам, а не вместе с процессом.
   */
  mainWindow.on('session-end', () => {
    sessionEnding = true
    if (quitting) return
    quitting = true
    void (async () => {
      try {
        await stopAllSafely()
      } catch (error) {
        logger.write(`[hub] выход при завершении работы Windows: ${String(error)}`)
      } finally {
        app.quit()
      }
    })()
  })

  /**
   * Открываем окно для закрытия от оболочки Windows.
   *
   * Программа работает с правами администратора, а оболочка Windows — список
   * окон по Alt+Tab, панель задач — обычными. UIPI не пропускает WM_CLOSE от
   * программы с меньшими правами к окну с большими, поэтому закрыть окно из
   * списка окон было нельзя: Windows видела живое окно, объявляла программу
   * «не отвечающей» и снимала задачу. Снятая задача убивает программу сразу,
   * мимо всякого выхода: компоненты остаются работать, а при следующем запуске
   * обход не включается — фильтр WinDivert занят прежней копией winws.
   *
   * Делаем это один раз, при создании окна, и в фоне: сборка компилируется
   * секунду-две, а окно должно появиться сразу.
   */
  openWindowToShell(mainWindow.getNativeWindowHandle(), (answer) => {
    // 3 — пропущены и WM_CLOSE, и WM_SYSCOMMAND; всё, что меньше, — в журнал:
    // по нему видно, дошло ли дело до Windows на этой машине.
    logger.write(`[hub] окно открыто для оболочки: ${answer || 'ответа нет'}`)
  })

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // внешние ссылки открываем в браузере по умолчанию, а не внутри окна
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
}

/**
 * Показываем окно — создаём заново, если его нет.
 *
 * Окно больше не живёт всё время работы программы: уходя в трей, оно
 * уничтожается, поэтому «показать окно» обычно значит «создать окно снова».
 * Создание занимает доли секунды — это плата за то, что закрытие окна из
 * списка окон больше не убивает программу.
 */
/** Сколько держим окно перехода: успевает прочитать, но не надоедает. */
const SPLASH_MS = 2600

/**
 * Окно перехода: «было 1.0.6 — стало 1.0.7».
 *
 * Программа поднимается уже обновлённой, поэтому увидеть этот переход может
 * только она сама: старая к этому моменту закрыта, установщик работает тихо.
 * Раньше вместо окна на экране висело командное окно сторожа — оно и смотрелось
 * чужим, и закрывалось не всегда.
 *
 * Окно не зависит от основного: у него нет своей предзагрузки и нет Node,
 * разметка полностью своя (см. updateSplashHtml). Оно живёт несколько секунд,
 * закрывается само и отдаёт экран настоящему окну.
 */
function showUpdateSplash(from: string, to: string, openMain: boolean, again = false): void {
  const lang = configStore.get().general.language
  const splash = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Окно не должно отсчитываться как второе окно программы: в панели задач
    // и в Alt+Tab ему делать нечего, оно на несколько секунд.
    skipTaskbar: true,
    alwaysOnTop: true,
    center: true,
    show: false,
    backgroundColor: '#09090b',
    title: APP_DIR_NAME,
    icon: windowIconPath(),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Своей разметке ничего внешнего не нужно: ни сеть, ни отдельные окна.
      offscreen: false
    }
  })
  splash.once('ready-to-show', () => splash.show())
  // Закрыть по щелчку: человеку не обязательно ждать, если он уже прочитал.
  const close = (): void => {
    if (!splash.isDestroyed()) splash.close()
  }
  splash.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(updateSplashHtml(from, to, lang, again))}`
  )
  setTimeout(() => {
    close()
    // Настоящее окно открываем сразу за переходом: пустая пауза между ними
    // читается как «программа задумалась».
    if (openMain) createWindow(true)
  }, SPLASH_MS)
}

function showWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    return
  }
  createWindow(true)
}

/**
 * Иконка приложения: рядом с exe, рядом с dev-сборкой, затем внутри asar.
 * Внутренний кандидат идёт до BASE_DIR, потому что рядом с exe в собранном
 * приложении icon.ico нет (electron-builder вживляет её в сам exe), а в asar
 * installer/icon.png лежит всегда — она же гарантия непустой иконки в трее.
 */
function appIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '../../installer/icon.png'),
    path.join(__dirname, '../../installer/icon.ico'),
    path.join(BASE_DIR, 'assets', 'icon.ico'),
    path.join(BASE_DIR, 'installer', 'icon.ico')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate))
}

/**
 * Иконка окна: Windows понимает и PNG, но .ico несёт сразу все размеры —
 * поэтому для окна предпочитаем его, а PNG остаётся запасным вариантом.
 */
function windowIconPath(): string | undefined {
  const candidates = [
    path.join(__dirname, '../../installer/icon.ico'),
    path.join(BASE_DIR, 'assets', 'icon.ico'),
    path.join(BASE_DIR, 'installer', 'icon.ico'),
    path.join(__dirname, '../../installer/icon.png')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? appIconPath()
}

/**
 * Запасная иконка: пустой nativeImage даёт в трее пустое место,
 * поэтому встроен маленький PNG (32×32, тёмный круг с молнией) — тот же знак,
 * что в окне. Два представления (1x и 2x), чтобы иконка была резкой на любом DPI.
 */
const FALLBACK_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABH0lEQVR4nM2X3QrDIAyFVXYpFAp7/wccFATvu4uRksZozU+3nUvrej5PQlZjECrnZR89r7VEyfumNmPTbXsN967rUwRzuQHMwRgbcKL7riC6D6XGWhB2EZtLjTmQEUS60zyETwKQBtfAJwAPc65JRxBNAt7mHAQLkPOye8Q++j1A4BQSmJtcw/V8oALPI4G7oqeipWh64NuK1trj00jeAZ6mBKR15/TwNKdrM4nc1gOz5VABeEQPUpWAnk4TPchcAou5C4BVqdYSe38UUs2eHmZArSW6JaAdZAeAJgVNanTqphDkn9JUmtODZ8ILmhQ08x8fuOmBWQhNuTjYEwCQzUJIux57gH7+Wf6fFxMLiNvVjIPABj25X05HMJykM+UN5BHcJ7eBzX8AAAAASUVORK5CYII='

function trayIcon(): Electron.NativeImage {
  const found = appIconPath()
  const fromFile = found ? nativeImage.createFromPath(found) : null
  if (fromFile && !fromFile.isEmpty()) return fromFile
  return nativeImage.createFromDataURL(FALLBACK_ICON_DATA_URL)
}

function createTray(): void {
  if (tray) return
  const image = trayIcon()
  tray = new Tray(image.resize({ width: 16, height: 16 }))
  tray.setToolTip(APP_DIR_NAME)
  updateTrayMenu()
  tray.on('double-click', () => showWindow())
}

/**
 * Меню трея.
 *
 * Обходы переключаются по одному: zapret и TG WS Proxy — разные вещи, и
 * включать их вместе чаще всего не нужно (Telegram через прокси — отдельно от
 * Discord и YouTube). Раньше в меню была одна кнопка на всё, и «выключить
 * телеграм, оставив запрет» из трея было невозможно.
 *
 * Подпись каждой строки говорит и что это за компонент, и что сейчас с ним:
 * «Zapret — остановлен» / «TG WS Proxy — работает».
 */
function updateTrayMenu(): void {
  if (!tray) return

  const items: Electron.MenuItemConstructorOptions[] = [
    { label: 'Показать окно', click: () => showWindow() },
    { type: 'separator' }
  ]

  // Строки только установленных компонентов: скачан один — в трее он один.
  // Отсутствующему здесь нечего делать: ни статуса, ни пуска (как и кнопки
  // в шапке окна). Подпись подписи меню обновляет себя сама: состав
  // установленного входит в signatureOf, и меню пересобирается при смене.
  const present = [zapret, tgws].filter(
    (component): component is NonNullable<typeof component> => Boolean(component) && component.installed()
  )

  for (const component of present) {
    const running = component.isRunning()
    items.push({
      label: `${component.title} — ${running ? 'работает' : 'остановлен'}`,
      click: () => {
        void (running ? component.stop() : component.start()).then(() => updateTrayMenu())
      }
    })
  }

  const anyRunning = zapret?.isRunning() || tgws?.isRunning()
  // «Запустить/остановить всё» есть, только когда есть что запускать.
  if (present.length > 0) {
    items.push(
      { type: 'separator' },
      {
        label: anyRunning ? 'Остановить всё' : 'Запустить всё',
        click: () => {
          void (anyRunning ? stopAll() : startAll())
        }
      }
    )
  }
  items.push(
    { type: 'separator' },
    {
      label: 'Выход',
      click: () => {
        quitting = true
        void (async () => {
          // Выход — он и есть выход: обходы гаснут вместе с программой.
          // Работающий обход без программы — это свёрнутое окно, а не выход.
          await stopAllSafely()
          app.quit()
        })()
      }
    }
  )

  tray.setContextMenu(Menu.buildFromTemplate(items))
}

/** Сообщает интерфейсу, развёрнуто ли окно. */
function broadcastWindowState(window: BrowserWindow | null): void {
  if (!window) return
  emit('window:maximized', window.isMaximized())
}

/**
 * «Запустить всё» из трея.
 *
 * Тумблеры автозапуска решают, что поднимать при запуске программы, — но не
 * это. Человек нажал «Запустить всё» своими руками, и раньше программа
 * спрашивала у настроек разрешение: если тумблер автозапуска Zapret был
 * выключен, кнопка молча ничего не делала с Zapret. Теперь запускается всё,
 * что установлено.
 */
/**
 * Поднимает оба компонента.
 *
 * Вместе, а не по очереди: раньше программа ждала, пока поднимется zapret, и
 * только потом принималась за TG WS Proxy — человек нажимал «Запустить всё» и
 * считал секунды, хотя друг другу компоненты не мешают.
 */
async function startAll(): Promise<void> {
  const startedAt = Date.now()
  await Promise.all(
    [zapret, tgws].map((component) => {
      if (!component) return Promise.resolve()
      if (!component.installed()) return Promise.resolve()
      return component.start()
    })
  )
  logger.write(`[hub] компоненты подняты за ${Date.now() - startedAt} мс`)
  broadcastAll()
  updateTrayMenu()
}

/** Переключение одного компонента: меню трея пересобирается само. */
async function toggleOne(key: 'zapret' | 'tgws'): Promise<void> {
  // Автозапуск и команда из трея делят этот путь: поднимать обход во время
  // установки обновления нельзя — установщик прибьёт программу вместе с
  // winws, и фильтр останется занятым.
  if (programUpdateRunning()) return
  const component = key === 'zapret' ? zapret : tgws
  if (!component) return
  if (component.isRunning()) await component.stop()
  else await component.start()
  broadcastAll()
  updateTrayMenu()
}

/**
 * Гасит обходы, не позволяя выходу зависнуть.
 *
 * Остановка — это обращения к системе (taskkill, PowerShell), а они иногда
 * подвисают. Виснущий выход — хуже неостановленного обхода: человек закроет
 * программу через диспетчер задач, и дозорный всё равно погасит компоненты.
 */
async function stopAllSafely(): Promise<void> {
  // Предел есть и у выхода: если компонент не отдаётся, ждём его не бесконечно,
  // иначе программа висит невидимым процессом и не закрывается вовсе.
  const STOP_TIMEOUT_MS = 12000
  await Promise.race([
    stopAll(),
    new Promise<void>((resolve) => setTimeout(resolve, STOP_TIMEOUT_MS))
  ])
}

async function stopAll(): Promise<void> {
  // Гасим оба компонента вместе, а не по очереди: выход не должен дожидаться,
  // пока догорит первый, чтобы приняться за второй.
  await Promise.all([zapret?.stop(), tgws?.stop()])
  // Выход программы гасит обходы силой дозорных и закрытия окна: мгновенная
  // смерть hub при живом winws попадает чиновнику службы драйвера посреди её
  // остановки — служба застревает «запускается», и фильтр занят до
  // перезагрузки. Та же болезнь, что у установщика обновлений: после stop()
  // ждём, пока ядро отдаст фильтр, прежде чем умереть.
  await zapret?.waitForFilterReleased?.()
  broadcastAll()
  updateTrayMenu()
}

/** Видно ли окно: свёрнутое в трей окно перерисовывать незачем. */
function windowOnScreen(): boolean {
  return !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()
}

/**
 * Подписывает компоненты на свои события, чтобы интерфейс узнавал о смене
 * статуса.
 *
 * Интервал не постоянный: когда программы не видно, состояние нужно только
 * значку в трее, а будить им интерфейс незачем — опрашиваем втрое реже. Как
 * только окно вернулось на экран, опрос снова частый, а свежее состояние
 * приходит сразу, не дожидаясь очередного прохода.
 */
/** Как часто опрашивать состояние службы zapret: sc query — это подпроцесс. */
const SERVICE_POLL_MIN_MS = 5000

function watchComponents(): void {
  let last = ''
  let timer: NodeJS.Timeout | null = null

  // Подпись — не только статус: почти всё, что человек может сделать мимо
  // программы, статус не трогает. Подложили папку компонента — «установлен»
  // обязан всплыть сам, без перезахода; убили winws через диспетчер задач,
  // когда процесс был не наш (восстановленная служба) — слежения за ним нет,
  // увидеть это может только опрос; переименовали winws.exe — «установлен»
  // при этом не меняется, поэтому путь следим отдельно.
  const signatureOf = (): string =>
    [
      zapret.status, zapret.statusReason, zapret.installed(), zapret.version() ?? '', zapret.winws,
      tgws.status, tgws.statusReason, tgws.installed(), tgws.version() ?? ''
    ].join('|')

  const tick = (): void => {
    const signature = signatureOf()
    if (signature !== last) {
      last = signature
      // Пока окна нет, рассылать состояние некому: интерфейс всё равно
      // обновится, едва окно вернётся (см. refreshOnShow). Значок в трее
      // от этого не зависит — он строится здесь же.
      if (windowOnScreen()) broadcastAll()
      updateTrayMenu()
    }
  }

  // Службу zapret можно ставить и снимать из service.bat — окном по верху
  // запущенной программы. Там спрашивать честно (sc query), но это подпроцесс
  // и редкий случай, поэтому отдельные часы: не чаще раза в 5 секунд, без
  // наложения друг на друга, и только когда подпись ничего не нашла.
  let serviceBusy = false
  let serviceLast = 0
  const serviceTick = (): void => {
    if (serviceBusy || Date.now() - serviceLast < SERVICE_POLL_MIN_MS) return
    serviceBusy = true
    serviceLast = Date.now()
    void zapret.serviceState().then((state: string | null) => {
      serviceBusy = false
      const signature = signatureOf()
      if (state === lastServiceState && signature === last) return
      lastServiceState = state
      last = signature
      if (windowOnScreen()) broadcastAll()
      updateTrayMenu()
    })
  }

  let lastServiceState: string | null = null

  const schedule = (): void => {
    const period = pollPeriodMs(windowOnScreen())
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      tick()
      serviceTick()
      schedule()
    }, period)
    timer.unref()
  }

  tick()
  schedule()
}

/**
 * Обновляет интерфейс, едва окно вернулось на экран.
 *
 * Пока программы не было видно, состояние ей не рассылалось — иначе каждое
 * обновление будило бы спящий интерфейс. Здесь она получает его целиком,
 * поэтому на экране всегда свежие цифры, а не те, что были до свёртывания.
 */
function refreshOnShow(window: BrowserWindow): void {
  window.on('show', () => {
    broadcastAll()
    broadcastWindowState(window)
  })
}

/** Как часто сверяемся с диспетчером задач. Стенд ускоряет через env. */
const AUTOSTART_WATCH_MS = Number(process.env.ZAPRET_HUB_AUTOSTART_WATCH_MS) || 3000

/**
 * Тумблер следом за диспетчером задач.
 *
 * Запись можно выключить прямо в диспетчере — в любой момент, и пока
 * программа работает. Тогда она остаётся в Run с меткой «выключено», и
 * тумблер обязан среагировать сразу: показывать «включено» там, где человек
 * сам выключил, было враньём. Обратное (включили в диспетчере) не трогаем:
 * висячая запись от прежней версии — не согласие человека.
 *
 * Саму запись не стираем: в диспетчере она обязана остаться как
 * «Отключено», а не пропасть вовсе — иначе человек думает, что программа
 * сама себя выдернула из автозагрузки. Стирает запись только деинсталлятор.
 */
async function syncAutostartToggle(): Promise<void> {
  if (!configStore.get().autostart.enabled) return
  if (!(await autostartDisabledExternally().catch(() => false))) return
  configStore.get().autostart.enabled = false
  configStore.save()
  emit('config:changed', configStore.get())
}

async function bootstrap(): Promise<void> {
  ensureDirs()
  configStore.load()

  // Сборку для заданий Windows компилируем сразу: она нужна дозорному в первые
  // же секунды после запуска компонента, а компиляция занимает секунду-две.
  // За это время распакованная копия TgWsProxy успела бы пожить без задания.
  warmUpJobHelper()

  // Дозорные прежней копии программы добивают её компоненты до 12 секунд
  // после её гибели. Если программу запустили сразу снова, такой дозорный
  // убивал бы уже наш, новый winws на самом старте (выглядит как «код выхода
  // 3221225794»). Снимаем их до подъёма компонентов.
  void Promise.all([killOrphanGuardians('zapret'), killOrphanGuardians('tgws')])

  zapret = new ZapretComponent()
  tgws = new TgWsComponent()
  attachServices({ zapret, tgws })
  registerIpc()

  logger.write(`[hub] запуск, версия ${app.getVersion()}, каталог ${BASE_DIR}`)
  // Где мы ищем компоненты и что нашли. Строка нужна для одного вопроса:
  // «программа пишет „компонент не установлен“, а он установлен». По этой
  // строке в журнале видно, в какой папке мы искали и какой из файлов не
  // нашли — раньше оставалось только гадать.
  // Это строка-помощь, а не часть работы программы: сбоем в ней запуск
  // останавливать нельзя ни в коем случае.
  try {
    const zapretFacts = zapret.installFacts()
    const tgwsFacts = tgws.installFacts()
    logger.write(
      `[hub] zapret: папка ${zapretFacts.dir}, service.bat ${zapretFacts.service ? 'есть' : 'нет'}, ` +
        `winws.exe ${zapretFacts.winws ?? 'нет'}, данных: ${DATA_ROOT}`
    )
    logger.write(`[hub] tg-ws-proxy: папка ${tgwsFacts.dir}, exe ${tgwsFacts.exe ?? 'нет'}`)
  } catch (error) {
    logger.write(`[hub] не удалось описать компоненты для журнала: ${String(error)}`)
  }
  if (process.platform === 'win32' && !isAdmin()) {
    // Поднял автозапуск (ключ --tray), а прав нет: запись в Run ведёт прямо
    // на программу — так её видно в диспетчере задач — и права добираем
    // молча, задачей планировщика. Задачи нет (не создалась, стёрли) —
    // старый путь: перезапуск с запросом UAC.
    if (startedAtLogin() && relaunchViaTask()) {
      logger.write('[hub] нет прав — подъём задачей планировщика (автозапуск)')
    } else {
      logger.write('[hub] нет прав администратора — перезапуск с повышением')
      relaunchElevated(process.execPath, process.argv.slice(1))
    }
    app.quit()
    return
  }

  const autostart = configStore.get().autostart

  // Окно создаём, только если его должны увидеть: запускаясь в трей, программа
  // не держит в памяти лишний интерфейс — а он появляется по первому щелчку по
  // иконке в трее (showWindow).
  // Обычно окно создаём, если его должны увидеть: запускаясь в трей, программа
  // не держит в памяти лишний интерфейс — а он появляется по первому щелчку по
  // иконке в трее (showWindow).
  const shouldShow = !startedAtLogin()
  // Сначала ключи — их передаёт сторож. Затем метка: установщик тоже умеет
  // поднимать программу сам, и тогда ключей нет, а окно перехода человек всё
  // равно должен увидеть. Метку пишет старая программа перед уходом на
  // установку (см. writeUpdateFlag), устаревшую метку не принимаем.
  const flag = takeUpdateFlag()
  const previous = updatedFrom() || flag?.from || ''
  const again = reinstalled() || flag?.reinstall === true
  // Переустановку показываем и тогда, когда версия не изменилась: программу
  // поставили заново, и человек должен это увидеть.
  if (previous && (again || previous !== app.getVersion())) {
    // Программу подняли после обновления или переустановки: показываем,
    // с какой версии пришли. Ключи передаёт сторож (см. spawnRelaunchGuard).
    logger.write(
      `[hub] запуск после ${again ? 'переустановки' : 'обновления'}: ${previous} → ${app.getVersion()}`
    )
    showUpdateSplash(previous, app.getVersion(), shouldShow, again)
  } else if (shouldShow) {
    createWindow()
  }
  createTray()
  watchComponents()

  // Запись автозапуска — не повод задерживать окно. Раньше мы ждали reg.exe
  // до создания окна, и программа думала лишние доли секунды на ровном месте:
  // запись в реестр ничему не мешает, а человеку важно увидеть окно.
  // Сверяем запись автозапуска при каждом старте, а не только при включении.
  // Включено — освежаем (путь к exe меняется при обновлении). Выключено, а
  // запись живая — глушим меткой диспетчера: Windows её не стартует, а в
  // списке автозагрузки она честно висит как «Отключено».
  void (async () => {
    const want = Boolean(autostart.enabled)
    const have = await autostartEnabled().catch(() => want)
    // Запись можно выключить и прямо в диспетчере задач: она остаётся в Run,
    // только с меткой «выключено». Тогда тумблер идёт следом за системой.
    if (want && !have && (await autostartDisabledExternally().catch(() => false))) {
      await syncAutostartToggle()
      return
    }
    if (want || have) await setAutostart(want, process.execPath).catch(() => {})
  })()

  // И та же сверка на ходу: диспетчер задач открыт у человека когда угодно,
  // а не только до нашего старта. Два reg query раз в три секунды — дёшево.
  setInterval(() => {
    void syncAutostartToggle()
  }, AUTOSTART_WATCH_MS).unref()

  // Обходы поднимаются сами, если включён их автозапуск, — независимо от того,
  // запущена программа вместе с Windows или руками. Раньше эта задержка
  // работала только внутри автозапуска Windows, и человек, включавший
  // «запускать Zapret при старте», не получал ничего: программа молча
  // останавливалась с остановленными обходами.
  const wanted: Array<[string, boolean]> = [
    ['zapret', autostart.startZapret],
    ['tgws', autostart.startTgws]
  ]
  const toStart = wanted.filter(([, on]) => on).map(([key]) => key as 'zapret' | 'tgws')
  if (toStart.length > 0) {
    const delay = autostart.delaySeconds
    const start = (): void => {
      const startedAt = Date.now()
      void (async () => {
        await Promise.all(toStart.map((key) => toggleOne(key)))
        logger.write(`[hub] автозапуск обходов занял ${Date.now() - startedAt} мс`)
      })()
    }
    if (delay > 0) setTimeout(start, delay * 1000).unref()
    else start()
  }

  // Проверка обновлений при запуске. Тумблер в интерфейсе один — «проверять
  // при запуске» в общих настройках; раньше требовался ещё и скрытый
  // updates.autoCheck, которого человек не видит, и проверка могла молча
  // не работать вовсе.
  if (configStore.get().general.checkUpdatesOnStart) {
    // force: запуск программы — это и есть обещанная проверка, а не фоновая:
    // «недавно проверяли» не должно её отменять, иначе после ручной проверки
    // и перезапуска программа шесть часов молчала.
    //
    // Свежая загрузка ПК — отдельная история: программа из автозапуска
    // поднимается раньше сети, и одна попытка обречена. Повторяем с
    // нарастающей паузой, пока сеть не оживёт, — суммарно около 12 минут,
    // этого хватает и на медленный Wi-Fi, и на модем.
    const delays = [4000, 30000, 60000, 120000, 300000, 300000]
    const attempt = (index: number): void => {
      if (index >= delays.length) return
      setTimeout(() => {
        announceUpdates(true)
          .then((result) => {
            if (result.networkDown) {
              attempt(index + 1)
              return
            }
            if (result.checked.length > 0 || result.app) {
              logger.write(`[hub] найдены обновления: ${result.checked.map((f) => f.key).join(', ') || 'программа'}`)
            }
          })
          .catch(() => attempt(index + 1))
      }, delays[index]).unref()
    }
    attempt(0)
  }
}

app.whenReady().then(bootstrap).catch((error) => {
  const message = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error)
  logger.write(`[hub] сбой запуска: ${message}`)
  // Окно может быть ещё не создано, поэтому сначала показываем системное
  // окно с текстом ошибки: раньше программа просто молчала в трее, и
  // разбираться приходилось по журналу.
  dialogError('Zapret Hub не запустился', message)
})

/**
 * Ошибка в системном окне — на случай, когда своего окна ещё нет.
 *
 * Пока программа не создала BrowserWindow, показать ошибку внутри интерфейса
 * негде, а упасть в журнал — значит оставить человека без ответа.
 */
function dialogError(title: string, message: string): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { dialog } = require('electron') as typeof import('electron')
    void dialog.showMessageBox({
      type: 'error',
      title: 'Zapret Hub',
      message: title,
      detail: message,
      buttons: ['Закрыть']
    })
  } catch {
    /* диалог не показался — в журнале уже есть запись */
  }
}

// Всё, что упало мимо обработчиков: показываем окном, а не только журналом.
// Ошибка вида «Cannot find module» раньше выглядела как «программа ничего не
// делает», потому что в интерфейс не попадала никак.
process.on('uncaughtException', (error) => {
  logger.write(`[hub] необработанная ошибка: ${error?.stack ?? String(error)}`)
  emit('error:notice', {
    source: 'unknown',
    title: 'В программе случилась ошибка',
    message: error instanceof Error ? error.message : String(error),
    detail: error instanceof Error ? error.stack ?? '' : ''
  })
})

process.on('unhandledRejection', (reason) => {
  const text = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason)
  logger.write(`[hub] не дождались ответа: ${text}`)
  emit('error:notice', {
    source: 'unknown',
    title: 'Действие не доведено до конца',
    message: reason instanceof Error ? reason.message : String(reason),
    detail: text
  })
})

app.on('second-instance', () => showWindow())

app.on('window-all-closed', () => {
  // Трей остаётся живым: закрытое окно не значит, что пора выходить.
})

/**
 * Выход.
 *
 * Обходы гаснут вместе с программой всегда: человек закрыл Zapret Hub —
 * значит, обход ему больше не нужен, а висящий winws.exe только мешает
 * (занятые файлы компонентов, обход без всякого управления). Оставить обход
 * работающим можно единственным способом — свернуть окно в трей.
 *
 * Дозорный страхует и те случаи, когда до этого кода дело не доходит: снятая
 * задача в диспетчере, падение, обрыв питания.
 */
app.on('before-quit', async (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  // Тот же порядок, что и при закрытии окна: сначала убираем окно, потом
  // гасим компоненты — иначе Windows успевает объявить программу зависшей.
  mainWindow?.hide()
  try {
    await stopAllSafely()
  } catch (error) {
    logger.write(`[hub] выход: остановка не удалась — ${String(error)}`)
  } finally {
    app.quit()
  }
})

app.on('will-quit', () => {
  zapret?.dispose?.()
  tgws?.dispose?.()
  logger.write('[hub] выход')
})

export { tmpDir }
export { ipcMain }
