/**
 * Единый контракт между главным процессом и интерфейсом.
 *
 * Методы сгруппированы по смыслу — window.hub.config.save(...), а не
 * window.hub['config:save'](...): так вызовы читаются как обычный код, и
 * главное, TypeScript проверяет их до сборки. Имена групп совпадают с именами
 * каналов IPC, но наружу торчит только эта форма.
 */

export type Lang = 'ru' | 'en'
export type ComponentKey = 'zapret' | 'tgws'
export type ProcessStatus = 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed'

export interface GeneralSettings {
  language: Lang
  /**
   * Темы нет намеренно: окно одно и всегда тёмное.
   *
   * Светлый вариант был бы отдельной раскладкой — все поверхности, рамки и
   * подписи пришлось бы держать в двух видах, а выглядело бы хуже. Пока
   * переключателя нет, поэтому и поля в настройках нет.
   */
  minimizeToTray: boolean
  sidebarCollapsed: boolean
  checkUpdatesOnStart: boolean
  /**
   * Какие установленные компоненты показывать панелями на главной. На запуск
   * мастер-кнопкой это не влияет: она всегда поднимает оба — настройка лишь
   * про видимость панелей.
   */
  homeShow: { zapret: boolean; tgws: boolean }
  /**
   * Кнопки компонентов (zapret, TG WS) с точкой статуса прямо в верхней
   * полосе окна: оттуда компонент можно пустить или остановить с любой
   * страницы. Выключено — в шапке только проверка обновлений и мастер-кнопка.
   */
  headerComponents: boolean
}

export interface AutostartSettings {
  enabled: boolean
  startZapret: boolean
  startTgws: boolean
  delaySeconds: number
}

export interface UpdateSettings {
  autoCheck: boolean
  /** Когда последний раз спрашивали GitHub, в секундах. */
  lastCheck: number
}

export interface ZapretSettings {
  strategy: string
  gameMode: 'disabled' | 'tcp' | 'udp' | 'all'
  gameTcpRange: string
  gameUdpRange: string
  ipsetMode: 'loaded' | 'none' | 'any'
  /**
   * Режим YouTube WS из service.bat пакета 2.0: отдельный профиль с wssize
   * для googlevideo. Храним у себя, и при установке пишем в
   * utils/youtube_ws.enabled — так его видит и service.bat из пакета.
   */
  youtubeWs: 'disabled' | 'ws-fake' | 'ws-disorder' | 'ws-disorder2'
  diagTargets: string[]
  /**
   * Разрешить правку целей диагностики.
   *
   * Выключено по умолчанию: список проверяемых сайтов и так рабочий, а
   * ошибочная строка в нём выдаёт «стратегия не работает» там, где стратегия
   * ни при чём. Правку открываем только осознанно.
   */
  editTargets: boolean
  /** Своя стратегия (custom.bat): вкладка и пункт в списке стратегий. */
  customBat: boolean
}

export interface TgwsSettings {
  host: string
  port: number
  secret: string
  dcIp: string[]
  bufKb: number
  poolSize: number
  verbose: boolean
  cfproxy: boolean
  forceTestDc: boolean
  noSecure: boolean
  checkUpdates: boolean
  logMaxMb: number
}

export interface AppConfig {
  version: number
  general: GeneralSettings
  autostart: AutostartSettings
  updates: UpdateSettings
  zapret: ZapretSettings
  tgws: TgwsSettings
}

/** Снимок одного компонента — то, что рисует карточка на экране. */
export interface ComponentSnapshot {
  key: ComponentKey
  status: ProcessStatus
  installed: boolean
  version: string
  reason: string
}

export interface ZapretState {
  status: ProcessStatus
  installed: boolean
  version: string
  strategies: string[]
  strategy: string
  gameMode: ZapretSettings['gameMode']
  gameTcpRange: string
  gameUdpRange: string
  ipsetMode: ZapretSettings['ipsetMode']
  ipsetState: 'loaded' | 'none' | 'any'
  youtubeWs: ZapretSettings['youtubeWs']
  /** Пакет понимает профиль YouTube WS (2.0+): иначе настройка прячется. */
  youtubeWsSupported: boolean
  lists: string[]
  reason: string
  serviceState: string | null
  /** Где на диске лежит пакет: программа умеет находить его в другой папке. */
  dir: string
}

export interface TgwsState {
  status: ProcessStatus
  installed: boolean
  version: string
  settings: TgwsSettings
  reason: string
  /** Где на диске лежит пакет. */
  dir: string
}

export interface HomeState {
  zapret: ComponentSnapshot
  tgws: ComponentSnapshot
  zapretState: ZapretState
  tgwsState: TgwsState
  anyRunning: boolean
}

export interface DiagnosticsTargetResult {
  name: string
  address: string
  /** Ответил ли сайт по HTTP. Ноль — HTTP не проверяли (цель вида PING:). */
  httpOk: boolean | null
  /** Код ответа: 200, 403… Ноль — ответа не было. */
  httpStatus: number
  /** Код выхода curl: 28, 35… Ноль — запрос дошёл. */
  httpCode: number
  pingOk: boolean | null
  pingMs: number | null
  error: string
}

/** Итог одной проверки системы. */
export type SysStatus = 'ok' | 'warn' | 'fail' | 'info'

/** Что можно починить кнопкой. */
export type SysFix = 'windivert' | 'conflicts' | 'zapret-service' | 'timestamps' | 'discord' | 'doh'

export interface SysCheck {
  /** Устойчивое имя: по нему интерфейс берёт подпись из своего словаря. */
  id: string
  status: SysStatus
  /** Данные проверки: что именно нашли. Показывается как есть. */
  detail: string
  /** Есть ли кнопка «починить». */
  fix?: SysFix
}

export interface UpdateInfo {
  key: ComponentKey
  current: string
  latest: string
  url: string
  notes: string
}

/**
 * Что известно о версии компонента.
 *
 * Раньше проверка отдавала только список тех, кому пора обновиться, и
 * интерфейс не отличал «проверили — всё свежее» от «проверить не удалось».
 * Из-за этого приходилось либо врать «актуальная версия», либо пугать
 * «устаревшей». Теперь ответ честный: latest пуст, если GitHub спросить
 * не вышло, и known говорит, можно ли на этот ответ опираться.
 */
export interface ComponentVersion {
  key: ComponentKey
  /** Что стоит у человека. */
  current: string
  /** Последняя версия на GitHub. Пусто, если узнать не удалось. */
  latest: string
  /** Удалось ли спросить GitHub. */
  known: boolean
  /**
   * Почему не узнали свежую версию: до GitHub не достучались (сеть молчит)
   * или ответили, но релиза с файлами там нет. Пусто, когда всё узнали.
   * Без этого «интернет лежит» и «в репозитории пусто» выглядели одинаково.
   */
  unknownReason?: 'network' | 'empty' | 'none' | null
  /** Есть ли что обновлять. */
  hasUpdate: boolean
}

/** Релиз компонента для выбора версии: тег без v и когда вышел. */
export interface ComponentRelease {
  tag: string
  publishedAt: string
}

export interface AppUpdateInfo {
  current: string
  latest: string
  url: string
  notes: string
  publishedAt: string
}

/** Заметки прошлого выпуска программы — для кнопки «Ещё изменения». */
export interface AppReleaseInfo {
  version: string
  notes: string
  publishedAt: string
  url: string
}

export type UpdateTarget = 'zapret' | 'tgws' | 'app'

/** Где обновление и сколько сделано. */
export interface UpdateProgress {
  target: UpdateTarget
  /** Этап: скачивание, распаковка, готово или сбой. */
  stage: 'download' | 'unpack' | 'done' | 'error'
  percent: number
  message: string
}

/** Глубокий «частичный» патч: любая ветка настроек может быть неполной. */
export type ConfigPatch = {
  [K in keyof AppConfig]?: AppConfig[K] extends object ? Partial<AppConfig[K]> : AppConfig[K]
}

// --------------------------------------------------------------- события

export interface MainEvents {
  /** Сменился статус компонента. */
  'component:status': { key: ComponentKey; status: ProcessStatus; reason?: string }
  /** Новая строка из журнала компонента. */
  'component:log': { key: ComponentKey; line: string }
  /** Обновилось состояние zapret. */
  'zapret:state': ZapretState
  /** custom.bat изменили снаружи (блокнот и т.п.) — полный новый текст. */
  'custom:changed': string
  /** Обновилось состояние TG WS Proxy. */
  'tgws:state': TgwsState
  /** Обновилось состояние главного экрана. */
  'home:state': HomeState
  /** Стратегия ответила на проверки. */
  'strategy:progress': { strategy: string; results: DiagnosticsTargetResult[] }
  'strategy:done': { strategy: string; results: DiagnosticsTargetResult[] }
  /** Прогон набора: проверяется очередная стратегия. */
  'diagnostics:progress': { strategy: string; done: number; total: number }
  /** Прогон набора закончился: победитель выбран (или не выбран). */
  'diagnostics:done': {
    winner: string | null
    applied: boolean
    results: Record<string, DiagnosticsTargetResult[]>
  }
  /** Нашлось обновление компонента. */
  'update:available': UpdateInfo
  /** Нашлась новая версия программы. */
  'app-update:available': AppUpdateInfo
  /** Программа просит показать сообщение. */
  toast: { kind: 'success' | 'warning' | 'error' | 'info'; text: string }
  /** Окно развернули на весь экран или вернули к прежнему размеру. */
  'window:maximized': boolean
  /**
   * Настройки сохранились — где угодно, не обязательно этим окном.
   *
   * Без этого события интерфейс видел только свои собственные записи: тумблер
   * в настройках переключался, значение уходило в файл, а картинка оставалась
   * прежней — и казалось, что тумблер «не сработал».
   */
  'config:changed': AppConfig
  /** Шаг скачивания или распаковки обновления. */
  'update:progress': UpdateProgress
  /**
   * Случилась ошибка, которую человек должен увидеть, а не искать в журнале.
   *
   * Тост для этого не годится: он исчезает через несколько секунд и не вмещает
   * ни стек, ни путь к папке. Поэтому у ошибок отдельное окно — с текстом,
   * который можно прочитать и скопировать.
   */
  'error:notice': ErrorNotice
}

/** Ошибка, показанная в отдельном окне. */
export interface ErrorNotice {
  /** Чем вызвана: «запуск», «проверка», «обновление», «папка». */
  source: 'startup' | 'start' | 'check' | 'update' | 'folder' | 'unknown'
  /** Заголовок окна: коротко, что не получилось. */
  title: string
  /** Что именно говорит программа или система. */
  message: string
  /** Подробности, если есть: путь, аргументы, стек. */
  detail?: string
}

// --------------------------------------------------------------- методы

export interface HubApi {
  config: {
    get(): Promise<AppConfig>
    save(patch: ConfigPatch): Promise<AppConfig>
  }

  home: {
    snapshot(): Promise<HomeState>
  }

  zapret: {
    snapshot(): Promise<ZapretState>
    setStrategy(name: string): Promise<ZapretState>
    setGameFilter(patch: { mode?: string; tcp?: string; udp?: string }): Promise<ZapretState>
    setIpsetMode(mode: string): Promise<ZapretState>
    setYoutubeWs(mode: string): Promise<ZapretState>
    lists(): Promise<string[]>
    readList(name: string): Promise<string>
    writeList(name: string, text: string): Promise<string[]>
    /** Своя стратегия (custom.bat): прочитать файл и перезаписать его. */
    readCustomBat(): Promise<string>
    writeCustomBat(text: string): Promise<{ ok: boolean; message: string }>
    commandLine(name?: string): Promise<string>
    removeService(): Promise<{ ok: boolean; message: string }>
  }

  tgws: {
    snapshot(): Promise<TgwsState>
    saveSettings(patch: Partial<TgwsSettings>): Promise<TgwsState>
  }

  process: {
    start(key: ComponentKey): Promise<{ ok: boolean; reason: string }>
    stop(key: ComponentKey): Promise<{ ok: boolean; reason: string }>
    /**
     * Атомарный перезапуск: остановка (с ожиданием свободного фильтра) и
     * запуск — одно задание в очереди компонента. Смену настроек обхода
     * применять только так, а не парой stop+start.
     */
    restart(key: ComponentKey): Promise<{ ok: boolean; reason: string }>
    startAll(): Promise<{ ok: boolean; reason: string }>
    stopAll(): Promise<{ ok: boolean; reason: string }>
  }

  diagnostics: {
    targets(): Promise<string[]>
    /**
     * Сохранить цели проверки. Плохие строки и повторные названия не пишутся:
     * ok=false и причина, конфиг остаётся прежним.
     */
    saveTargets(lines: string[]): Promise<{ ok: boolean; reason: string; targets: string[] }>
    checkOne(target: string): Promise<DiagnosticsTargetResult>
    testStrategy(strategy: string): Promise<{ strategy: string; results: DiagnosticsTargetResult[] }>
    checkAll(): Promise<DiagnosticsTargetResult[]>
    /**
     * Проверить стратегию, которая выбрана сейчас.
     *
     * Не то же, что testStrategy: ту сначала применяют, а эту проверяют как
     * есть. Работающий обход не трогаем вовсе — иначе главная страница гасила
     * бы обход ради проверки и человек оставался бы без связи на минуту.
     */
    probeCurrent(): Promise<{ ok: boolean; reason: string; results: DiagnosticsTargetResult[] }>
    /**
     * Резко остановить проверку с главной: замеры прерываются, поднятый ради
     * проверки обход гасится. Свой работающий обход не трогает.
     */
    probeAll(): Promise<{ anyOk: boolean; results: DiagnosticsTargetResult[] }>
    /** Идёт ли прогон прямо сейчас, и какую стратегию он проверяет. */
    status(): Promise<{ busy: boolean; strategy: string | null; done: number; total: number }>
    /** Идёт ли проверка стратегии с главной: Диагностика на это время не запускает свою. */
    probeStatus(): Promise<{ busy: boolean }>
    /**
     * Прогон набора стратегий.
     *
     * Идёт в главном процессе, а не в интерфейсе: уходишь с раздела
     * диагностики — прогон не должен рваться, и вернувшись, человек видит его
     * живым, а не дважды нажимает «Прогнать» на уже идущий прогон.
     */
    runQueue(strategies: string[]): Promise<{
      busy: boolean
      winner: string | null
      applied: boolean
      results: Record<string, DiagnosticsTargetResult[]>
    }>
    /** Остановить идущий прогон: обходы гасятся, прежняя стратегия вернётся. */
    stop(): Promise<{ ok: boolean; reason: string }>
  }

  sysdiag: {
    /** Проверки системы: то же, что делает service.bat пакета zapret. */
    run(): Promise<SysCheck[]>
    /** Починить то, что можно: служба WinDivert, чужие обходы, кэш Discord. */
    /**
     * Починить то, что можно: служба WinDivert, чужие обходы, кэш Discord,
     * зашифрованный DNS в браузерах.
     *
     * `option` — уточнение; для «doh» это адрес провайдера или «off».
     */
    fix(id: SysFix, option?: string): Promise<{ ok: boolean; message: string }>
  }

  updates: {
    /** Проверяет обновления. force — проверить, даже если срок не вышел. */
    /**
     * Проверить обновления компонентов. quiet — фоновая проверка при запуске:
     * ошибку сети держит при себе, человек её не просил.
     */
    check(force: boolean, quiet?: boolean): Promise<{ checked: UpdateInfo[]; versions: ComponentVersion[] }>
    apply(key: ComponentKey): Promise<{ ok: boolean; message: string }>
    /** Список версий компонента на GitHub — для выбора вручную. Страница — 20 штук. */
    versions(key: ComponentKey, page?: number): Promise<ComponentRelease[]>
    /** Точный поиск версии по тегу — когда в списке её ещё не видно. */
    findVersion(key: ComponentKey, tag: string): Promise<ComponentRelease | null>
    /** Поиск по началу номера: «1.4» → все 1.4.x, что есть на GitHub. */
    searchVersions(key: ComponentKey, query: string): Promise<ComponentRelease[]>
    /** Ставит выбранную человеком версию (откат или переход). */
    installVersion(key: ComponentKey, tag: string): Promise<{ ok: boolean; message: string }>
    /**
     * Удаляет компонент с диска целиком: работающий гасится, папка
     * стирается. После этого его настройки прячутся, а скачать заново
     * можно в любой момент.
     */
    remove(key: ComponentKey): Promise<{ ok: boolean; message: string }>
  }

  appUpdate: {
    check(force: boolean): Promise<{ available: boolean; info: AppUpdateInfo | null }>
    /** Скачивает установщик и запускает его. */
    apply(): Promise<{ ok: boolean; message: string }>
    /** Выпуски программы, новые первыми, — для «Ещё изменения» в окне релиза. */
    releases(): Promise<AppReleaseInfo[]>
  }

  shell: {
    /**
     * Открыть папку в проводнике.
     *
     * Вместе с ответом уходит путь: если проводник не открылся, окно ошибки
     * покажет и причину, и ту самую папку, которую искали.
     */
    openPath(target: 'components' | 'logs' | 'zapret' | 'tgws'): Promise<{ ok: boolean; path: string; reason: string }>
    openUrl(url: string): Promise<{ ok: boolean }>
  }

  app: {
    /** Версия программы. */
    version(): Promise<string>
    /** Где лежит деинсталлятор. Пустой путь — программа запущена не из установки. */
    uninstallInfo(): Promise<{ path: string; reason: string }>
    /** Запускает деинсталлятор и закрывает программу. */
    uninstall(): Promise<{ ok: boolean; reason: string }>
    /**
     * Переустановка программы.
     *
     * Ставит ту же версию заново — на случай, когда программа сломана или
     * поставлена криво. Если на GitHub к этому моменту вышла новая версия,
     * ответ говорит об этом (`kind: 'update'`), и человек решает сам:
     * ставить то же самое или обновиться.
     */
    reinstall(): Promise<{ ok: boolean; message: string; kind: 'reinstall' | 'update'; info: AppUpdateInfo | null }>
    /**
     * Перезапускает программу.
     *
     * Нужен там, где настройка меняет поведение самой программы, а не только
     * картинку: язык интерфейса — как раз такой случай. Конфиг при этом уже
     * сохранён зовущей стороной, перезапуск только применяет его.
     */
    restart(): Promise<void>
  }

  window: {
    minimize(): Promise<void>
    close(): Promise<void>
    isMaximized(): Promise<boolean>
    /** Развернуть на весь экран или вернуть прежний размер. */
    toggleMaximize(): Promise<void>
  }

  /** Подписка на событие из главного процесса. Возвращает функцию отписки. */
  on<K extends keyof MainEvents>(channel: K, listener: (payload: MainEvents[K]) => void): () => void
}
