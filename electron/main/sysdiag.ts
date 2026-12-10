/**
 * Диагностика системы: те же проверки, что делает `service.bat` пакета zapret.
 *
 * Зачем она в программе. Прежняя версия умела проверять только сайты, а причина
 * «почему обход не работает» чаще всего не в стратегии, а в системе: включён
 * системный прокси, стоит Adguard, в системе осталась служба WinDivert от другой
 * копии winws, пакет распакован в папку с кириллицей или в OneDrive. Человек
 * этого не видит и идёт перезагружать компьютер.
 *
 * Устройство нарочно разделено на две части:
 *   • `collectFacts()` — собирает «сырые» факты командами Windows. Здесь ничего
 *     не решается, только факты, и проверить это в песочнице нельзя;
 *   • `evaluateFacts()` — превращает факты в список проверок. Чистая функция:
 *     она проверяется тестом на заранее заготовленных фактах, и её поведение не
 *     зависит от того, на какой машине запустили.
 *
 * Проверки названы по именам из service.bat, чтобы их можно было сверить.
 */
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import {
  IS_WINDOWS,
  pidsByName,
  powershell,
  queryService,
  releaseWinDivert,
  removeService,
  run,
  tcpTimestampsOpt,
  timestampsOn,
  winwsPids as winwsProcessPids
} from './win32'
import type { BrowserDoh } from './browsers'
import { scanBrowsers } from './browsers'
import { DATA_ROOT, resolveZapretBinDir } from './paths'

/** Итог проверки. */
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

/** Сырые факты о системе — всё, что нужно знать, чтобы принять решение. */
export interface SysFacts {
  /** Вывод `sc query` — по нему ищем конфликтующие службы. */
  services: string
  bfe: string
  winDivert: string
  zapretService: string
  proxyEnable: string
  proxyServer: string
  /** Tcp1323Opts: бит 1 — метки времени. null — значения в реестре нет. */
  timestampsOpts: number | null
  adguard: boolean
  winwsPids: number[]
  dohCount: number
  hosts: string
  paths: string[]
  oneDrive: string
  winDivertSys: boolean
  /** Зашифрованный DNS по браузерам. */
  browsers: BrowserDoh[]
}

const EMPTY_FACTS: SysFacts = {
  services: '',
  bfe: 'NOT_FOUND',
  winDivert: 'NOT_FOUND',
  zapretService: 'NOT_FOUND',
  proxyEnable: '',
  proxyServer: '',
  timestampsOpts: null,
  adguard: false,
  winwsPids: [],
  dohCount: 0,
  hosts: '',
  paths: [],
  oneDrive: '',
  winDivertSys: false,
  browsers: []
}

/** Службы, которые дерутся с zapret за WinDivert. */
export const CONFLICT_SERVICES = ['GoodbyeDPI', 'discordfix_zapret', 'winws1', 'winws2']

/** Папки кэша Discord: их чистят, когда Discord не открывается. */
const DISCORD_FOLDERS = ['discord', 'discordptb', 'discordcanary', 'discorddevelopment']
const DISCORD_PROCESSES = ['Discord.exe', 'DiscordPTB.exe', 'DiscordCanary.exe', 'DiscordDevelopment.exe']

/** Кириллица в пути: так выходит, когда пакет распакован в «Загрузки» и т.п. */
const CYRILLIC = /[а-яёА-ЯЁ]/

/** Включён ли системный прокси. */
function proxyOn(facts: SysFacts): boolean {
  return /0x1/.test(facts.proxyEnable)
}

/** Работает ли служба (не «нет такой» и не «остановлена»). */
function busy(state: string): boolean {
  return state !== '' && state !== 'NOT_FOUND' && state !== 'STOPPED'
}

/** Есть ли в выводе `sc query` служба с таким именем. */
function serviceNamed(services: string, name: string): boolean {
  return new RegExp(`SERVICE_NAME:\\s*${name}\\s*$`, 'im').test(services)
}

/** Все совпадения служб по подстроке — так service.bat ищет Killer и Check Point. */
function servicesMatching(services: string, needles: string[]): string[] {
  const names = new Set<string>()
  for (const line of services.split(/\r?\n/)) {
    const match = /SERVICE_NAME:\s*(.+)$/i.exec(line)
    if (!match) continue
    const name = match[1].trim()
    const lower = name.toLowerCase()
    if (needles.every((needle) => lower.includes(needle.toLowerCase()))) names.add(name)
  }
  return [...names]
}

/**
 * Факты → список проверок.
 *
 * Чистая функция: тест кормит ей заготовленные факты и сравнивает итог. Порядок
 * проверок — как в service.bat: сначала то, что ломает обход совсем, потом то,
 * что может мешать.
 */
export function evaluateFacts(facts: SysFacts): SysCheck[] {
  const checks: SysCheck[] = []

  // Base Filtering Engine — без него WinDivert не работает вовсе.
  const bfeKnown = facts.bfe !== 'NOT_FOUND' && facts.bfe !== 'UNKNOWN'
  checks.push(
    facts.bfe === 'RUNNING'
      ? { id: 'bfe', status: 'ok', detail: '' }
      : bfeKnown
        ? // служба есть и стоит — обход действительно не запустится
          { id: 'bfe', status: 'fail', detail: '' }
        : // состояние прочитать не удалось: человеку говорим понятное, а не «UNKNOWN»
          { id: 'bfe', status: 'warn', detail: '' }
  )

  // Системный прокси: часть стратегий уходит в него и не находит блокировку.
  checks.push(
    proxyOn(facts)
      ? {
          id: 'proxy',
          status: 'warn',
          detail: facts.proxyServer ? facts.proxyServer : ''
        }
      : { id: 'proxy', status: 'ok', detail: '' }
  )

  // TCP-метки времени: без них часть стратегий не заводится.
  checks.push(
    timestampsOn(facts.timestampsOpts)
      ? { id: 'timestamps', status: 'ok', detail: '' }
      : { id: 'timestamps', status: 'warn', detail: '', fix: 'timestamps' }
  )

  // Adguard: известный конфликт с Discord.
  checks.push(
    facts.adguard
      ? { id: 'adguard', status: 'fail', detail: 'AdguardSvc.exe' }
      : { id: 'adguard', status: 'ok', detail: '' }
  )

  // Killer, Intel Connectivity, Check Point, SmartByte: сетевое оборудование и
  // антивирусы, которые сами лезут в пакеты.
  const killer = servicesMatching(facts.services, ['killer'])
  checks.push(
    killer.length > 0
      ? { id: 'killer', status: 'fail', detail: killer.join(', ') }
      : { id: 'killer', status: 'ok', detail: '' }
  )

  const intel = servicesMatching(facts.services, ['intel', 'connectivity'])
  checks.push(
    intel.length > 0
      ? { id: 'intel', status: 'fail', detail: intel.join(', ') }
      : { id: 'intel', status: 'ok', detail: '' }
  )

  const checkpoint = servicesMatching(facts.services, ['tracsrvwrapper']).concat(
    servicesMatching(facts.services, ['epwd'])
  )
  checks.push(
    checkpoint.length > 0
      ? { id: 'checkpoint', status: 'fail', detail: checkpoint.join(', ') }
      : { id: 'checkpoint', status: 'ok', detail: '' }
  )

  const smartbyte = servicesMatching(facts.services, ['smartbyte'])
  checks.push(
    smartbyte.length > 0
      ? { id: 'smartbyte', status: 'fail', detail: smartbyte.join(', ') }
      : { id: 'smartbyte', status: 'ok', detail: '' }
  )

  // Кириллица в пути пакета: winws.exe с ней не всегда справляется.
  const cyrillicPaths = facts.paths.filter((dir) => CYRILLIC.test(dir))
  checks.push(
    cyrillicPaths.length > 0
      ? { id: 'cyrillic', status: 'warn', detail: cyrillicPaths.join(', ') }
      : { id: 'cyrillic', status: 'ok', detail: '' }
  )

  // OneDrive: файлы пакета оказываются в облаке, и winws читает их странно.
  const oneDrivePath =
    facts.oneDrive && facts.paths.find((dir) => dir.toLowerCase().startsWith(facts.oneDrive.toLowerCase()))
  checks.push(
    oneDrivePath
      ? { id: 'onedrive', status: 'fail', detail: oneDrivePath }
      : { id: 'onedrive', status: 'ok', detail: '' }
  )

  // WinDivert64.sys — драйвер, без которого не поедет ничего.
  checks.push(
    facts.winDivertSys
      ? { id: 'windivert-sys', status: 'ok', detail: '' }
      : { id: 'windivert-sys', status: 'fail', detail: '' }
  )

  // VPN: сведение, а не замечание. Свой обход поверх чужого и правда источник
  // странностей, но службу человек не выключит — она ему нужна. Поэтому в
  // «Замечания» строка не попадает, а напоминание остаётся на всякий случай.
  const vpn = servicesMatching(facts.services, ['happservice'])
  checks.push(
    vpn.length > 0
      ? { id: 'vpn', status: 'info', detail: vpn.join(', ') }
      : { id: 'vpn', status: 'ok', detail: '' }
  )

  // Зашифрованный DNS: без него провайдер видит запросы и режет их раньше.
  // Системный DoH браузеры не используют, поэтому смотрим и на них: есть
  // установленный браузер без DoH — предлагаем включить, включён — даём выключить.
  const dohOn = facts.browsers.filter((item) => item.installed && item.on && item.confirmed)
  const dohMaybe = facts.browsers.filter((item) => item.installed && item.on && !item.confirmed)
  const dohReady = facts.browsers.filter((item) => item.installed)
  const dohDetail = [
    ...(dohOn.length > 0 ? [dohOn.map((item) => item.name).join(', ')] : []),
    ...(dohMaybe.length > 0 ? [`${dohMaybe.map((item) => item.name).join(', ')} без подтверждения`] : [])
  ].join('; ')
  checks.push(
    facts.dohCount > 0
      ? { id: 'doh', status: 'ok', detail: '' }
      : dohOn.length > 0
        ? { id: 'doh', status: 'ok', detail: dohDetail, fix: 'doh' }
        : dohReady.length > 0
          ? { id: 'doh', status: 'info', detail: dohDetail, fix: 'doh' }
          : { id: 'doh', status: 'info', detail: '' }
  )

  // hosts с записями про YouTube: сайт уходит по IP, и обход его не касается.
  checks.push(
    /youtube\.com|youtu\.be/i.test(facts.hosts)
      ? { id: 'hosts', status: 'warn', detail: '' }
      : { id: 'hosts', status: 'ok', detail: '' }
  )

  // Служба WinDivert есть, а winws не запущен — вот это и есть «фильтр занят»:
  // драйвер остался в системе от чужой копии и не отдаёт фильтр нашей.
  checks.push(
    facts.winwsPids.length === 0 && busy(facts.winDivert)
      ? { id: 'windivert', status: 'warn', detail: facts.winDivert, fix: 'windivert' }
      : { id: 'windivert', status: 'ok', detail: facts.winwsPids.length > 0 ? '' : facts.winDivert }
  )

  // Чужие обходы, зарегистрированные службами.
  const conflicts = CONFLICT_SERVICES.filter((name) => serviceNamed(facts.services, name))
  checks.push(
    conflicts.length > 0
      ? { id: 'conflicts', status: 'fail', detail: conflicts.join(', '), fix: 'conflicts' }
      : { id: 'conflicts', status: 'ok', detail: '' }
  )

  // Служба «zapret» от service.bat: она и наша программа дерутся за WinDivert.
  checks.push(
    busy(facts.zapretService)
      ? {
          id: 'zapret-service',
          status: 'fail',
          detail: facts.zapretService,
          fix: 'zapret-service'
        }
      : { id: 'zapret-service', status: 'ok', detail: '' }
  )

  // Сколько копий winws работает прямо сейчас — просто чтобы было видно.
  checks.push({
    id: 'winws',
    status: 'info',
    detail: facts.winwsPids.length > 0 ? facts.winwsPids.join(', ') : ''
  })

  return checks
}

/** Читает значение из реестра пользователя. */
async function regQuery(value: string, key: string): Promise<string> {
  const result = await run('reg', ['query', key, '/v', value])
  if (result.code !== 0) return ''
  const match = new RegExp(`${value}\\s+REG_\\w+\\s+(.+)$`, 'im').exec(result.stdout)
  return match ? match[1].trim() : ''
}

/** Собирает факты о системе. Всё, что можно — параллельно. */
export async function collectFacts(): Promise<SysFacts> {
  if (!IS_WINDOWS) return { ...EMPTY_FACTS }

  const hostsFile = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')
  const dohScript =
    "Get-ChildItem -Recurse -Path 'HKLM:System\\CurrentControlSet\\Services\\Dnscache\\InterfaceSpecificParameters\\' " +
    '-ErrorAction SilentlyContinue | Get-ItemProperty -ErrorAction SilentlyContinue | ' +
    'Where-Object { $_.DohFlags -gt 0 } | Measure-Object | Select-Object -ExpandProperty Count'

  const [services, bfe, winDivert, winDivert14, zapretService, timestamps, adguardPids, winwsPids, doh] =
    await Promise.all([
      run('sc', ['query', 'type=', 'service', 'state=', 'all'], 25000),
      queryService('BFE'),
      queryService('WinDivert'),
      // В свежих версиях пакета драйвер ставится службой WinDivert14. Если
      // смотреть только на WinDivert, проверка пропускает ровно тот случай,
      // из-за которого её и делали: фильтр занят, а проверка молчит «ок».
      queryService('WinDivert14'),
      queryService('zapret'),
      tcpTimestampsOpt(),
      pidsByName('AdguardSvc'),
      // Обе эпохи бинарника: winws.exe у пакетов 1.x, winws2.exe у 2.0+.
      winwsProcessPids(),
      powershell(dohScript, 25000)
    ])

  let hosts = ''
  try {
    hosts = fs.readFileSync(hostsFile, 'utf8')
  } catch {
    /* hosts недоступен — не беда, проверка скажет «ок» */
  }

  let winDivertSys = false
  try {
    winDivertSys = fs.existsSync(path.join(resolveZapretBinDir(), 'WinDivert64.sys'))
  } catch {
    /* пакет не установлен — проверка честно скажет «файла нет» */
  }

  const dohCount = Number(doh.stdout.trim().split(/\r?\n/).pop() ?? '0')
  const browsers = await scanBrowsers()

  return {
    services: services.stdout,
    bfe,
    // Держит фильтр та из двух служб, которая ещё жива.
    winDivert: busy(winDivert) ? winDivert : winDivert14,
    zapretService,
    proxyEnable: await regQuery('ProxyEnable', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'),
    proxyServer: await regQuery('ProxyServer', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'),
    timestampsOpts: timestamps,
    adguard: adguardPids.length > 0,
    winwsPids,
    dohCount: Number.isFinite(dohCount) ? dohCount : 0,
    hosts,
    paths: [path.dirname(app.getPath('exe')), DATA_ROOT],
    oneDrive: process.env.OneDrive ?? '',
    winDivertSys,
    browsers
  }
}

/** Полный прогон: собрать факты и разобрать их. */
export async function runSystemChecks(): Promise<SysCheck[]> {
  return evaluateFacts(await collectFacts())
}

/**
 * Освобождает фильтр WinDivert: останавливает службу драйвера и ждёт.
 *
 * Раньше здесь просто гасилась запись службы, и программа рапортовала
 * «WinDivert удалён», потому что записи и правда больше не было. Но загруженный
 * драйвер от этого никуда не девался: он оставался в ядре и продолжал держать
 * фильтр, из-за чего обход не запускался ровно с той же ошибкой. Человек видел
 * «Готово» и ничего не произошло.
 *
 * Теперь порядок такой же, как при запуске обхода: сначала гасим копии winws
 * (они держат открытые описатели драйвера), потом снимаем службу, потом ждём,
 * пока фильтр и правда отдадут. И отвечаем по факту, а не по команде: если
 * фильтр не отдали — так и говорим.
 *
 * Запись службы намеренно не удаляем. Удалённая остаётся «на удаление», пока
 * ядро не отдаст объекты драйвера, и создать её заново уже нельзя — обход не
 * поднимается до перезагрузки компьютера. Остановленной службы достаточно:
 * драйвер поднимется сам, когда winws откроет фильтр.
 */
export async function fixWinDivert(): Promise<{ ok: boolean; message: string }> {
  const freed = await releaseWinDivert(new Set<number>(), { stopTimeoutMs: 15000, settleMs: 8000 })
  if (!freed.freed) {
    return {
      ok: false,
      message: `фильтр WinDivert не отдают: служба ${freed.state}. Закройте программы, которые его держат, или перезагрузите компьютер`
    }
  }
  return {
    ok: true,
    message:
      freed.killed.length > 0
        ? `фильтр свободен: остановлено копий winws — ${freed.killed.length}, служба драйвера снята`
        : 'фильтр свободен: служба драйвера снята'
  }
}

/** Удаляет службы чужих обходов: GoodbyeDPI, discordfix_zapret, winws1, winws2. */
export async function fixConflicts(): Promise<{ ok: boolean; message: string }> {
  const before = await scQuery()
  const found = CONFLICT_SERVICES.filter((name) => serviceNamed(before.stdout, name))
  if (found.length === 0) return { ok: true, message: 'конфликтующих служб нет' }
  for (const name of found) {
    await run('net', ['stop', name], 15000)
    await run('sc', ['stop', name], 15000)
    await run('sc', ['delete', name], 15000)
  }
  // Переспрашиваем систему, а не верим коду удаления: `sc delete` отвечает
  // успехом и тогда, когда служба только помечена к удалению и продолжает
  // работать до перезагрузки.
  const after = await scQuery()
  const left = CONFLICT_SERVICES.filter((name) => serviceNamed(after.stdout, name))
  return left.length === 0
    ? { ok: true, message: `удалено: ${found.join(', ')}` }
    : { ok: false, message: `не удалились: ${left.join(', ')} (службы снимутся после перезагрузки)` }
}

/** Список служб Windows — один и тот же запрос и для проверки, и для починки. */
async function scQuery(): Promise<{ code: number; stdout: string; stderr: string }> {
  return run('sc', ['query', 'type=', 'service', 'state=', 'all'], 25000)
}

/** Удаляет службу «zapret», поставленную service.bat. */
export async function fixZapretService(): Promise<{ ok: boolean; message: string }> {
  await removeService('zapret')
  // Состояние читаем заново: удаление отвечает успехом и тогда, когда служба
  // лишь помечена к удалению, а работает до перезагрузки.
  const state = await queryService('zapret')
  const gone = state === 'NOT_FOUND' || state === 'STOPPED'
  return gone
    ? { ok: true, message: 'служба «zapret» удалена' }
    : { ok: false, message: `служба «zapret» на месте (${state}) — она снимется после перезагрузки` }
}

/** Чистит кэш Discord: помогает, когда Discord не открывается при живом обходе. */
export async function fixDiscordCache(): Promise<{ ok: boolean; message: string }> {
  const root = process.env.APPDATA ?? ''
  const killed: string[] = []
  for (const image of DISCORD_PROCESSES) {
    const pids = await pidsByName(image.replace(/\.exe$/i, ''))
    for (const pid of pids) {
      const result = await run('taskkill', ['/PID', String(pid), '/F'], 8000)
      if (result.code === 0) killed.push(image)
    }
  }

  let cleaned = 0
  for (const folder of DISCORD_FOLDERS) {
    const base = path.join(root, folder)
    if (!fs.existsSync(base)) continue
    for (const cache of ['Cache', 'Code Cache', 'GPUCache']) {
      const target = path.join(base, cache)
      if (!fs.existsSync(target)) continue
      try {
        fs.rmSync(target, { recursive: true, force: true })
        cleaned += 1
      } catch {
        /* папка занята — покажем, что успели */
      }
    }
  }
  // «Готово» говорим только тогда, когда что-то и правда сделано. Раньше
  // кнопка рапортовала успех всегда — даже если Discord не был запущен, а папок
  // кэша не было вовсе: человек нажимал «починить», видел «Готово» и не видел
  // никакой перемены.
  if (killed.length === 0 && cleaned === 0) {
    return {
      ok: false,
      message: 'чистить нечего: Discord не запущен, папки кэша пусты'
    }
  }
  return {
    ok: true,
    message: `закрыто: ${killed.length > 0 ? killed.join(', ') : 'ничего'}, папок очищено: ${cleaned}`
  }
}
