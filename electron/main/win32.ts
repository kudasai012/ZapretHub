/**
 * Windows-обвязка: права администратора, службы, чужие процессы, реестр.
 *
 * Всё через штатные утилиты Windows (sc, taskkill, reg, PowerShell) —
 * никаких нативных модулей вроде node-ffi: они ломают сборку, а эти вызовы
 * достаточно быстрые и не требуют прав сверх тех, что у программы уже есть.
 */
import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
export const IS_WINDOWS = process.platform === 'win32'

/**
 * Выполняет команду, не показывая окно консоли.
 *
 * Наружу — для модулей вроде sysdiag, которым нужны свои вызовы sc и netsh.
 * Здесь они и остаются: единственное место, где программа общается с системой.
 */
export function run(
  file: string,
  args: string[],
  timeout = 15000
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === 'number') {
          resolve({ code: (error as NodeJS.ErrnoException & { code: number }).code, stdout, stderr })
          return
        }
        if (error) {
          resolve({ code: 1, stdout, stderr: String(error.message ?? error) })
          return
        }
        resolve({ code: 0, stdout, stderr })
      }
    )
  })
}

/** Запускает PowerShell со скриптом и возвращает текст stdout. */
export async function powershell(script: string, timeout = 20000): Promise<{ code: number; stdout: string; stderr: string }> {
  const tmp = path.join(
    os.tmpdir(),
    `zh-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`
  )
  try {
    fs.writeFileSync(tmp, `$ErrorActionPreference='SilentlyContinue'\n${script}\n`, 'utf8')
    const result = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmp],
      timeout
    )
    return result
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* временный файл не наша забота */
    }
  }
}

/**
 * Есть ли права администратора.
 *
 * Проверка идёт синхронной командой `net session`, а она не быстрая: её звали
 * и при запуске программы, и перед каждым запуском компонента, и из интерфейса
 * — на старте обхода это складывалось в секунды ожидания. Права за время
 * работы программы не меняются: программу на ходу не переподнимают. Поэтому
 * спрашиваем один раз и помним.
 */
let adminCache: boolean | null = null
export function isAdmin(): boolean {
  if (!IS_WINDOWS) return true
  if (adminCache !== null) return adminCache
  try {
    // net session требует повышения и падает без него
    const { execSync } = require('node:child_process') as typeof import('node:child_process')
    execSync('net session', { stdio: 'ignore', windowsHide: true })
    adminCache = true
  } catch {
    adminCache = false
  }
  return adminCache
}

/** Перезапускает программу с повышением прав через UAC. */
export function relaunchElevated(execPath: string, args: string[] = []): boolean {
  if (!IS_WINDOWS) return false
  try {
    const ps = [
      `$p = Start-Process -FilePath '${execPath.replace(/'/g, "''")}'`,
      `-ArgumentList '${args.join(' ').replace(/'/g, "''")}'`,
      `-Verb RunAs -PassThru`,
      `if ($p) { exit 0 } else { exit 1 }`
    ].join(' ')
    const result = runSyncHidden('powershell.exe', ['-NoProfile', '-Command', ps])
    return result === 0
  } catch {
    return false
  }
}

function runSyncHidden(file: string, args: string[]): number {
  try {
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process')
    const r = spawnSync(file, args, { windowsHide: true, stdio: 'ignore' })
    return r.status ?? 1
  } catch {
    return 1
  }
}

// --------------------------------------------------------------- службы

export type ServiceState = 'RUNNING' | 'STOPPED' | 'START_PENDING' | 'STOP_PENDING' | 'UNKNOWN' | 'NOT_FOUND'

/** Слова состояний в выводе `sc query`: они не переводятся, в отличие от подписей. */
const SC_STATE_WORDS: Record<string, ServiceState> = {
  STOPPED: 'STOPPED',
  START_PENDING: 'START_PENDING',
  STOP_PENDING: 'STOP_PENDING',
  RUNNING: 'RUNNING',
  PAUSED: 'UNKNOWN'
}

/**
 * Состояние службы.
 *
 * Спрашиваем `sc query` — это доли секунды, тогда как ради PowerShell
 * поднимается целый процесс, и проверка службы перед каждым запуском обхода
 * стоила около секунды. Подписи в выводе sc напечатаны на языке системы, зато
 * само состояние — английским словом: его и ищем.
 *
 * Не узнали — спрашиваем Get-Service: он отвечает всегда, просто медленнее.
 */
/**
 * Честное состояние службы драйвера: SCM плюс реестр.
 *
 * sc query отвечает «не найдена» и тогда, когда служба просто помечена к
 * удалению, а драйвер ещё жив в ядре. Для фильтра это решающая разница:
 * «не найдена» — свободен, «помечена к удалению» — занят до перезагрузки.
 * Поэтому драйверные службы спрашиваем через queryDriverService, а не голым
 * queryService.
 */
export async function queryDriverService(name: string): Promise<ServiceState | 'DELETE_PENDING'> {
  const state = await queryService(name)
  if (state !== 'NOT_FOUND') return state
  return (await serviceMarkedForDelete(name)) ? 'DELETE_PENDING' : 'NOT_FOUND'
}

export async function queryService(name: string): Promise<ServiceState> {
  if (!IS_WINDOWS) return 'NOT_FOUND'
  const sc = await run('sc', ['query', name], 10000)
  if (sc.code === 0) {
    const match = /([1-4])\s+(STOPPED|START_PENDING|STOP_PENDING|RUNNING|PAUSED)\b/i.exec(sc.stdout)
    if (match) return SC_STATE_WORDS[match[2].toUpperCase()] ?? 'UNKNOWN'
  } else {
    // Службы нет: sc отвечает кодом 1060.
    return 'NOT_FOUND'
  }
  const safe = name.replace(/'/g, "''")
  const ps =
    `$s = Get-Service -Name '${safe}' -ErrorAction SilentlyContinue; ` +
    "if ($null -eq $s) { 'NOT_FOUND' } else { $s.Status.ToString().ToUpperInvariant() }"
  const result = await powershell(ps, 15000)
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const state = (lines[lines.length - 1] ?? '').toUpperCase()
  if (state === 'NOT_FOUND') return 'NOT_FOUND'
  if (state === '') return 'UNKNOWN'
  return state as ServiceState
}

export async function removeService(name: string): Promise<boolean> {
  if (!IS_WINDOWS) return false
  // сначала останавливаем, иначе удаление зависнет
  await run('sc', ['stop', name])
  await new Promise((r) => setTimeout(r, 1500))
  const result = await run('sc', ['delete', name])
  return result.code === 0
}

// --------------------------------------------------------------- процессы

/** Строка снимка процессов: номер, родитель, образ, командная строка. */
export interface ProcessRow {
  pid: number
  parent: number
  name: string
  command: string
}

/**
 * Как долго снимок считается свежим.
 *
 * Проверки идут одна за другой — образ, путь, порт, дозорные, — и каждая раньше
 * запускала свой PowerShell. Снимок сводит их к одному запросу: пока он свежий,
 * отвечаем из памяти.
 */
const SNAPSHOT_TTL_MS = 700

let snapshot: { at: number; rows: ProcessRow[] } | null = null
let snapshotQuery: Promise<ProcessRow[]> | null = null

/** Разбирает строки снимка: поля разделены табуляцией. */
export function parseProcessRows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const pid = Number(parts[0].trim())
    if (!Number.isFinite(pid) || pid <= 0) continue
    const parent = Number(parts[1].trim())
    rows.push({
      pid,
      parent: Number.isFinite(parent) ? parent : 0,
      name: (parts[2] ?? '').trim(),
      command: parts.slice(3).join('\t').trim()
    })
  }
  return rows
}

async function queryProcessRows(): Promise<ProcessRow[]> {
  // Один запрос вместо пяти: номер, родитель, образ и командная строка сразу.
  // Табуляции и переводы строк из командной строки убраны — на них делится
  // разбор. Символы берём по коду, чтобы не путать кавычки на пути в PowerShell.
  const ps =
    '$sep = [char]9; ' +
    'Get-CimInstance Win32_Process | ForEach-Object { ' +
    '$c = ([string]$_.CommandLine).Replace([char]9, [char]32).Replace([char]10, [char]32).Replace([char]13, [char]32); ' +
    '$_.ProcessId.ToString() + $sep + $_.ParentProcessId.ToString() + $sep + ([string]$_.Name) + $sep + $c }'
  const result = await powershell(ps, 15000)
  return parseProcessRows(result.stdout)
}

/**
 * Снимок всех процессов в системе.
 *
 * `fresh` — нужен именно сейчас, а не секунду назад: так спрашивают там, где
 * только что что-то убили и ждут, что система это уже заметила.
 *
 * Пока запрос идёт, остальные дожидаются его же, а не запускают свой: пять
 * проверок подряд — это один PowerShell, а не пять.
 */
export async function processRows(fresh = false): Promise<ProcessRow[]> {
  if (!IS_WINDOWS) return []
  if (!fresh && snapshot && Date.now() - snapshot.at < SNAPSHOT_TTL_MS) return snapshot.rows
  if (!snapshotQuery) {
    snapshotQuery = queryProcessRows()
      .then((rows) => {
        snapshot = { at: Date.now(), rows }
        return rows
      })
      .catch(() => [] as ProcessRow[])
      .then((rows) => {
        snapshotQuery = null
        return rows
      })
  }
  return snapshotQuery
}

/**
 * Снимок больше не годится.
 *
 * Только что погасили процесс — значит, в таблице процессов всё по-другому, и
 * следующие проверки должны увидеть это, а не память секундой раньше.
 */
export function invalidateSnapshot(): void {
  snapshot = null
}

/** PID всех дочерних процессов данного PID, включая его самого. */
export async function processTree(rootPid: number): Promise<Set<number>> {
  const tree = new Set<number>([rootPid])
  if (!IS_WINDOWS) return tree
  const rows = await processRows()
  const children = new Map<number, number[]>()
  for (const row of rows) {
    const list = children.get(row.parent)
    if (list) list.push(row.pid)
    else children.set(row.parent, [row.pid])
  }
  // Дерево собираем в памяти: раньше на каждый уровень уходил свой запрос к
  // системе, и глубокое дерево компонента стоило несколько секунд.
  const queue: number[] = [rootPid]
  while (queue.length > 0) {
    const pid = queue.pop() as number
    for (const child of children.get(pid) ?? []) {
      if (tree.has(child)) continue
      tree.add(child)
      queue.push(child)
    }
  }
  return tree
}

/**
 * Запасной путь к PID по имени образа: `tasklist`.
 *
 * Снимок процессов — опрос WMI, а он на некоторых машинах бывает выключен или
 * сломан. Если снимок пуст (а процессы в Windows есть всегда), имя спрашиваем
 * у tasklist: пропустить чужой winws.exe дороже, чем лишний вызов.
 */
async function pidsByNameTasklist(image: string): Promise<number[]> {
  const result = await run('tasklist', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], 10000)
  const pids: number[] = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^"([^"]*)","(\d+)"/.exec(line.trim())
    if (!match) continue
    const pid = Number(match[2])
    if (Number.isFinite(pid) && pid > 0) pids.push(pid)
  }
  return pids
}

/** PID всех запущенных процессов с данным именем образа. */
export async function pidsByName(image: string, fresh = false): Promise<number[]> {
  if (!IS_WINDOWS || !image) return []
  const rows = await processRows(fresh)
  const want = image.toLowerCase()
  const withExe = want.endsWith('.exe') ? want : `${want}.exe`
  const found = rows
    .filter((row) => {
      const name = row.name.toLowerCase()
      return name === want || name === withExe
    })
    .map((row) => row.pid)
  if (found.length > 0 || rows.length > 0) return found
  return pidsByNameTasklist(image)
}

/**
 * Имена процессов winws.
 *
 * С пакета 2.0.0 zapret переехал на ядро zapret2, и его бинарник называется
 * winws2.exe. Искать только «winws» значит не увидеть новую копию: программа
 * решит, что фильтр никто не держит, и поднимет второй процесс поверх живого
 * — ту самую драку за фильтр, которую мы здесь и гасим.
 */
export const WINWS_IMAGES = ['winws', 'winws2']

/** PID всех копий winws независимо от поколения ядра. */
export async function winwsPids(fresh = false): Promise<number[]> {
  const lists = await Promise.all(WINWS_IMAGES.map((image) => pidsByName(image, fresh)))
  return [...new Set(lists.flat())]
}

/**
 * Гасит дерево процессов: taskkill /T /F добивает и распакованные копии.
 *
 * Дерево перебирать не нужно — taskkill /T гасит его сам. Раньше перед этим
 * шёл обход дерева через WMI, по запросу на каждый уровень, и остановка
 * компонента упиралась в эти секунды.
 */
export async function killTree(pid: number): Promise<void> {
  if (!IS_WINDOWS) return
  const result = await run('taskkill', ['/PID', String(pid), '/T', '/F'], 8000)
  if (result.code === 0) invalidateSnapshot()
}

/** Гасит процессы по имени образа, минуя собственные PID. Возвращает убитые. */
export async function killForeignProcesses(image: string, ownPids: Set<number>): Promise<number[]> {
  const pids = await pidsByName(image)
  const killed: number[] = []
  for (const pid of pids) {
    if (ownPids.has(pid)) continue
    const result = await run('taskkill', ['/PID', String(pid), '/T', '/F'], 8000)
    if (result.code === 0) killed.push(pid)
  }
  if (killed.length > 0) invalidateSnapshot()
  return killed
}

/**
 * Имена служб драйвера WinDivert.
 *
 * В свежих версиях пакета драйвер ставится службой WinDivert14, а не
 * WinDivert. Снимать надо обе: оставшаяся вторая продолжает держать фильтр,
 * и обход не включается ровно с той же ошибкой, из-за которой её и чинили.
 */
export const WINDIVERT_SERVICES = ['WinDivert', 'WinDivert14']

/** Держит ли служба драйвера фильтр: остановленная и удалённая — не держит. */
export function holdsFilter(state: ServiceState | 'DELETE_PENDING'): boolean {
  // DELETE_PENDING: запись закрыта для SCM, но драйвер ещё в ядре и держит
  // фильтр до перезагрузки. «Не найдена» и «остановлена» — свободен.
  return state !== 'NOT_FOUND' && state !== 'STOPPED'
}

/**
 * Снимает дозорных, оставшихся от прежних запусков программы.
 *
 * Дозорный — отдельный PowerShell, который гасит компонент, едва программа
 * исчезла. Он живёт дольше своей программы: если программу сняли задачей,
 * дозорный ещё какое-то время ищет, кого ему погасить, и находит по имени
 * образа — в том числе ту копию winws.exe, которую только что подняла новая
 * программа. Отсюда и берётся «фильтр WinDivert занят» на свежем запуске:
 * winws стартует, чужой дозорный его убивает, фильтр остаётся полуоткрытым.
 *
 * Своих дозорных не трогаем: они берегут работающий сейчас обход.
 */
export async function killOrphanGuardians(key: string): Promise<number[]> {
  if (!IS_WINDOWS) return []
  const needle = `ZapretHub.Guardian.${key}.`
  const self = `.${process.pid}.ps1`
  // Ищем по снимку процессов: отдельный запрос ради дозорных стоил столько же,
  // сколько вся подготовка к запуску обхода.
  const rows = await processRows()
  const killed: number[] = []
  for (const row of rows) {
    if (!/powershell/i.test(row.name)) continue
    if (!row.command.includes(needle) || row.command.includes(self)) continue
    const pid = row.pid
    const result = await run('taskkill', ['/PID', String(pid), '/T', '/F'], 8000)
    if (result.code === 0) killed.push(pid)
  }
  if (killed.length > 0) invalidateSnapshot()
  return killed
}

/**
 * Путь к файлу драйвера из записи службы.
 *
 * `sc qc` печатает названия полей на языке системы (на русской Windows это
 * «ИМЯ_ДВОИЧНОГО_ФАЙЛА»), поэтому спрашиваем реестр: имена значений в нём не
 * переводятся никогда.
 */
async function serviceImagePath(name: string): Promise<string | null> {
  const key = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${name}`
  const out = await run('reg', ['query', key, '/v', 'ImagePath'], 8000)
  if (out.code !== 0) return null
  const match = /ImagePath\s+REG_\w+\s+(.+)/i.exec(out.stdout)
  return match ? normalizeDriverPath(match[1].trim()) : null
}

/** Путь из реестра в обычный: `\??\C:\...`, `\SystemRoot\...`. */
export function normalizeDriverPath(value: string): string {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  return value
    .replace(/^\\\?\?\\/i, '')
    .replace(/^\\SystemRoot\\/i, `${systemRoot}\\`)
    .replace(/^SystemRoot\\/i, `${systemRoot}\\`)
}

/**
 * Убирает запись службы драйвера.
 *
 * `sc delete` отвещает ошибкой 1072 («служба уже помечена к удалению») и
 * тогда, когда удаление и правда не прошло: запись держится, пока живы
 * описатели. Поэтому повторяем — на практике проходит со второй-третьей
 * попытки, и проверяем по факту, а не по коду возврата.
 */
async function deleteServiceRecord(name: string): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await run('sc', ['delete', name], 8000)
    await new Promise((resolve) => setTimeout(resolve, 600))
    if ((await queryService(name)) === 'NOT_FOUND') return true
  }
  return (await queryService(name)) === 'NOT_FOUND'
}

/**
 * Служба драйвера помечена к удалению, но сам драйвер ещё загружен в ядро.
 *
 * SCM такую службу уже не открывает: sc query отвечает «не найдена», и
 * holdsFilter по честному состоянию говорит «свободен». Это ложь: фильтр
 * держит загруженный драйвер, и следующий winws упирается в него. Раньше
 * программа крутила «запускается» до бесконечности, и человек шёл
 * перезагружать компьютер. Читаем реестр напрямую — DeleteFlag там виден
 * даже тогда, когда SCM запись уже закрыл.
 */
export async function serviceMarkedForDelete(name: string): Promise<boolean> {
  if (!IS_WINDOWS) return false
  const safe = name.replace(/'/g, "''")
  const ps =
    `try { $r = Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\${safe}' ` +
    `-Name DeleteFlag -ErrorAction Stop; [int]$r.DeleteFlag } catch { 0 }`
  const result = await powershell(ps, 10000)
  return /(^|\r|\n)\s*1\s*($|\r|\n)/.test(result.stdout)
}

/** Ждёт, пока ни одна служба драйвера не держит фильтр. */
async function waitServiceFree(budgetMs: number): Promise<ServiceState | 'DELETE_PENDING'> {
  const until = Date.now() + budgetMs
  for (;;) {
    const states = await Promise.all(WINDIVERT_SERVICES.map((name) => queryDriverService(name)))
    const state = states.find(holdsFilter) ?? 'NOT_FOUND'
    if (!holdsFilter(state) || Date.now() >= until) return state
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/**
 * Освобождает фильтр WinDivert, занятый прежней копией winws.
 *
 * Порядок обратен тому, что напрашивается. Сначала гасим все копии winws:
 * именно они держат открытые описатели драйвера. Потом снимаем службу
 * драйвера — и только потом ждём, пока ядро отдаст фильтр: оно делает это не
 * в ту же миллисекунду, когда убит последний владелец.
 *
 * Дальше — главное. Если служба не останавливается (STOP_PENDING и вечное
 * «The object is referenced by other objects so cannot be deleted»), одного
 * ожидания мало: застрявший драйвер держит свои объекты в ядре, пока жива его
 * запись. Запись надо убрать — тогда система выгружает драйвер, а WinDivert
 * ставит службу заново при следующем открытии фильтра, уже чистую. Именно так
 * эту ошибку и лечат в самом zapret (`sc stop` + `sc delete`).
 *
 * Удалять запись на ровном месте по-прежнему нельзя: пока ядро не отдало
 * объекты, она остаётся «на удаление» (ошибка 1072), и создать её заново уже
 * не выйдет. Поэтому удаление — только как крайний шаг, когда служба и правда
 * застряла, и только с проверкой по факту.
 */
export async function releaseWinDivert(
  ownPids: Set<number> = new Set<number>(),
  options: { stopTimeoutMs?: number; settleMs?: number } = {}
): Promise<{ freed: boolean; killed: number[]; state: ServiceState | 'DELETE_PENDING'; steps: string[] }> {
  const stopTimeout = options.stopTimeoutMs ?? 8000
  const settle = options.settleMs ?? 5000
  const steps: string[] = []
  if (!IS_WINDOWS) return { freed: true, killed: [], state: 'NOT_FOUND', steps }
  const killed: number[] = []

  // 1. Чужие копии winws: они и есть владельцы фильтра.
  const deadline = Date.now() + settle
  for (;;) {
    // Свежий снимок: только что погасили, и система должна это показать.
    const foreign = (await winwsPids(true)).filter((pid) => !ownPids.has(pid))
    if (foreign.length === 0 || Date.now() >= deadline) break
    for (const pid of foreign) {
      const result = await run('taskkill', ['/PID', String(pid), '/T', '/F'], 8000)
      if (result.code === 0) killed.push(pid)
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }

  // 2. Запись, которая указывает на несуществующий файл драйвера.
  //    WinDivert убирает службу только после удачного запуска, поэтому запись
  //    от удалённой папки или чужой программы живёт вечно и ломает все
  //    следующие запуски — даже когда рядом с winws лежит исправный драйвер.
  for (const name of WINDIVERT_SERVICES) {
    const image = await serviceImagePath(name)
    if (!image || fs.existsSync(image)) continue
    steps.push(`служба ${name} указывает на отсутствующий файл ${image} — убираю запись`)
    await deleteServiceRecord(name)
  }

  // 3. Останавливаем службу драйвера.
  for (const name of WINDIVERT_SERVICES) {
    if ((await queryService(name)) === 'NOT_FOUND') continue
    await run('net', ['stop', name], stopTimeout)
    await run('sc', ['stop', name], stopTimeout)
  }

  // 4. Ждём, пока служба действительно отпустит фильтр, а не обещает это.
  let state = await waitServiceFree(settle)

  // 5. Застряла — снимаем запись целиком. Это и есть лечение: чистый драйвер
  //    поднимается сам, при следующем открытии фильтра.
  if (holdsFilter(state)) {
    for (const name of WINDIVERT_SERVICES) {
      const honest = await queryDriverService(name)
      if (honest === 'NOT_FOUND') continue
      if (honest === 'DELETE_PENDING') {
        // Запись уже помечена к удалению (это сделал service.bat, увидев
        // «winws не запущен, а драйвер активен»). SCM её не открывает, и
        // снимать нечего: драйвер отдаст фильтр только после перезагрузки.
        steps.push(`служба ${name} помечена к удалению, но драйвер ещё в ядре — фильтр освободится после перезагрузки`)
        continue
      }
      steps.push(`служба ${name} застряла в состоянии ${honest} — убираю запись`)
      const removed = await deleteServiceRecord(name)
      if (!removed) {
        steps.push(`запись ${name} не убралась — она помечена к удалению, тут поможет только перезагрузка`)
      }
    }
    state = await waitServiceFree(settle)
  }

  return { freed: !holdsFilter(state), killed, state, steps }
}

/** Включает TCP-метки времени — без них часть стратегий не работает. */
const TCP_PARAM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters'

/**
 * Значение Tcp1323Opts: бит 0 — масштабирование окна, бит 1 — метки времени.
 * null — значения в реестре нет, действует встроенный по умолчанию.
 *
 * Читаем реестр, а не вывод `netsh interface tcp show global`: netsh печатает
 * названия параметров на языке системы, поэтому на русской Windows подстрока
 * «timestamps» в выводе не находилась и проверка вечно показывала «выключено» —
 * даже сразу после того, как метки включили.
 */
export async function tcpTimestampsOpt(): Promise<number | null> {
  if (!IS_WINDOWS) return null
  // `reg query` отвечает за доли секунды, а PowerShell ради одного значения
  // реестра поднимал отдельный процесс.
  const result = await run('reg', ['query', TCP_PARAM_KEY, '/v', 'Tcp1323Opts'], 10000)
  const match = /Tcp1323Opts\s+REG_DWORD\s+(0x[0-9a-fA-F]+|\d+)/i.exec(result.stdout)
  if (match) {
    const raw = match[1]
    const value = /^0x/i.test(raw) ? Number.parseInt(raw.slice(2), 16) : Number.parseInt(raw, 10)
    if (Number.isFinite(value)) return value
  }
  // Вывод не узнали — спросим PowerShell: он отвечает всегда, просто медленнее.
  const ps =
    "$v = (Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters' " +
    "-Name Tcp1323Opts -ErrorAction SilentlyContinue).Tcp1323Opts; " +
    "if ($null -eq $v) { '' } else { [int]$v }"
  const fallback = await powershell(ps, 15000)
  const lines = fallback.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const value = Number.parseInt(lines[lines.length - 1] ?? '', 10)
  return Number.isFinite(value) ? value : null
}

/** Включены ли метки времени: бит 1 в Tcp1323Opts. */
export function timestampsOn(opt: number | null): boolean {
  return opt !== null && (opt & 2) !== 0
}

/**
 * Включает метки времени, не выключая по пути масштабирование окна.
 *
 * Один netsh сбрасывает Tcp1323Opts целиком в 2: метки появляются, а
 * масштабирование окна гаснет. Поэтому сначала netsh — чтобы подействовало на
 * уже работающие соединения, — потом реестр, где выставлен только нужный бит.
 */
export async function enableTcpTimestamps(): Promise<boolean> {
  if (!IS_WINDOWS) return false
  // Метки времени включают один раз и навсегда. Раньше каждый запуск обхода
  // платил за netsh и запись в реестр — секунды на ровном месте. Если бит уже
  // стоит, делать нечего.
  if (timestampsOn(await tcpTimestampsOpt())) return true
  await run('netsh', ['interface', 'tcp', 'set', 'global', 'timestamps=enabled'], 10000)
  if (timestampsOn(await tcpTimestampsOpt())) return true
  const current = await tcpTimestampsOpt()
  const next = (current ?? 3) | 2
  const result = await run(
    'reg',
    ['add', TCP_PARAM_KEY, '/v', 'Tcp1323Opts', '/t', 'REG_DWORD', '/d', String(next), '/f'],
    10000
  )
  return result.code === 0
}

// --------------------------------------------------------------- реестр

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const RUN_VALUE = 'ZapretHub'

/** Имя задачи планировщика, которая поднимает программу при входе. */
const TASK_NAME = 'ZapretHub'

/**
 * Метка «включено/выключено» из диспетчера задач.
 *
 * Диспетчер не стирает запись из Run, когда человек жмёт «Отключить»: он
 * пишет сюда REG_BINARY, и первый байт решает всё — чётный (02, 06)
 * «включено», нечётный (03) «выключено». Кто смотрит только в Run, видит
 * включённый автозапуск там, где человек его давно выключил, — ровно тот
 * баг, из-за которого тумблер врал.
 */
const STARTUP_APPROVED_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'

/** REG_BINARY со включённой меткой: 02 и нули, двенадцать байт. */
const STARTUP_ENABLED_BINARY = '020000000000000000000000'

/** REG_BINARY с выключенной меткой: 03 и нули — «Отключено» в диспетчере. */
const STARTUP_DISABLED_BINARY = '030000000000000000000000'

/** Пишет или убирает запись автозапуска в реестре пользователя. */
/**
 * Ключ, с которым Windows поднимает программу при входе в систему.
 *
 * Его пишет в реестр автозапуск, и по нему программа понимает, что её
 * запустил вход в Windows, а не человек. Разница важна: при входе в систему
 * окно не показывается вовсе — программа поднимается в трей и молча делает
 * свою работу. Человек же, запустивший программу руками, видит окно, если не
 * включил «запускать свёрнутым». Это две разные настройки, и путать их нельзя.
 *
 * Константа одна на оба места — запись в реестр и проверку при старте:
 * разойдись они, автозапуск снова начал бы раскрывать окно на весь экран.
 */
export const LOGIN_ARG = '--tray'

/** Программу поднял вход в Windows, а не человек. */
export function startedAtLogin(): boolean {
  return process.argv.includes(LOGIN_ARG)
}

/**
 * Автозапуск программы при входе в Windows.
 *
 * Раньше это была запись в Run: Windows поднимала программу обычными правами,
 * она их не находила и перезапускалась через UAC. На деле это значило, что при
 * каждом входе человек видел запрос повышения, а если не отвечал — не видел и
 * самой программы: ни окна, ни иконки в трее, хотя тумблер был включён.
 *
 * Теперь автозапуск — задача планировщика с ключом `/rl highest`: согласие
 * спрашивается один раз, когда тумблер включают, а дальше программа
 * поднимается уже с правами администратора, без всяких окон, и сразу уходит в
 * трей — ключ `--tray` уезжает в команде задачи.
 *
 * Прежнюю запись в Run не оставляем рядом, а убираем: иначе программа
 * стартовала бы дважды. Если задачу создать не вышло (нет прав или старая
 * Windows), пишем Run, как раньше, — пусть будет хоть так.
 */
/**
 * Автозапуск: запись в Run ведёт прямо на программу.
 *
 * Раньше запись звала посредника (schtasks /run …), и в диспетчере задач на
 * вкладке «Автозагрузка» человек видел его, а не программу: поиск по
 * «zapret» находил непонятную запись без имени и иконки Zapret Hub. Теперь
 * в Run лежит сама программа с ключом --tray — диспетчер показывает её имя
 * и значок, как у всех.
 *
 * Прав администратора при этом не теряем: программа стартует обычной, видит
 * --tray и отсутствие прав и молча поднимает себя через задачу
 * планировщика с /rl highest (см. relaunchViaTask в index.ts) — без окна
 * UAC. Задача без своего триггера («один раз» в давно прошедшее время)
 * служит чистым подъёмником прав.
 */
export async function setAutostart(
  enabled: boolean,
  exePath: string,
  args: string = LOGIN_ARG
): Promise<boolean> {
  if (!IS_WINDOWS) return false
  const command = `"${exePath}"${args ? ` ${args}` : ''}`
  if (!enabled) {
    await run('schtasks', ['/delete', '/tn', TASK_NAME, '/f'])
    // Запись в Run не стираем: человек ждёт увидеть её в диспетчере задач как
    // «Отключено», а не пропавшую вовсе. Метка «выключено» делает запись
    // мёртвой для входа в Windows, но живой для списка автозагрузки.
    // Стирает запись только деинсталлятор (installer.nsh).
    const marker = await run('reg', ['query', RUN_KEY, '/v', RUN_VALUE])
    if (marker.code === 0) {
      await disarmStartupApproved()
    } else {
      // Записи нет — и метки быть не должно, иначе в диспетчере повиснет
      // призрак без цели.
      await run('reg', ['delete', STARTUP_APPROVED_KEY, '/v', RUN_VALUE, '/f'])
    }
    // Проверяем фактом, а не кодами возврата.
    return !(await autostartEnabled())
  }
  const task = await run(
    'schtasks',
    // Триггер «один раз в 00:00» сегодня уже прошёл, поэтому сама задача
    // никогда не стартует: она чистый подъёмник прав. Её зовёт программа
    // сама, когда стартовала без прав (relaunchViaTask).
    ['/create', '/tn', TASK_NAME, '/tr', command, '/sc', 'once', '/st', '00:00', '/rl', 'highest', '/f'],
    20000
  )
  if (task.code !== 0) {
    // Задача не создалась — как раньше: прямая запись в Run. Прав
    // администратора при входе не будет, но автозапуск останется.
    const fallback = await run(
      'reg',
      ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', command, '/f']
    )
    await armStartupApproved()
    return fallback.code === 0
  }
  // Запись в Run — сама программа, а не посредник: так её видно в
  // диспетчере задач. Права она добирает сама: при старте с --tray без прав
  // поднимает себя задачей планировщика (relaunchViaTask).
  const marker = await run('reg', [
    'add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ',
    '/d', command, '/f'
  ])
  await armStartupApproved()
  return marker.code === 0
}

/**
 * Ставит метку «включено» в глазах диспетчера задач.
 *
 * Без этого ловушка: человек когда-то нажал «Отключить» в диспетчере, метка
 * «выключено» осталась, и наша свежая запись в Run молча не работает —
 * Windows смотрит на метку, а не на запись.
 */
async function armStartupApproved(): Promise<void> {
  await run('reg', [
    'add', STARTUP_APPROVED_KEY, '/v', RUN_VALUE, '/t', 'REG_BINARY',
    '/d', STARTUP_ENABLED_BINARY, '/f'
  ])
}

/**
 * Метка «выключено» для диспетчера задач: запись в Run остаётся, но Windows
 * её не стартует, а диспетчер показывает «Отключено». Ровно то же самое
 * пишет сам диспетчер, когда человек жмёт «Отключить».
 */
async function disarmStartupApproved(): Promise<void> {
  await run('reg', [
    'add', STARTUP_APPROVED_KEY, '/v', RUN_VALUE, '/t', 'REG_BINARY',
    '/d', STARTUP_DISABLED_BINARY, '/f'
  ])
}

/**
 * Поднимает программу через задачу планировщика: молча, без окна UAC.
 *
 * Задача создана с /rl highest, поэтому schtasks /run из обычного контекста
 * стартует программу с правами администратора. Это путь автозапуска: запись
 * в Run зовёт программу обычными правами, а та поднимает себя задачей.
 * Задачи нет (не создалась, стёрли) — false, и дальше старый путь через UAC.
 */
export function relaunchViaTask(): boolean {
  if (!IS_WINDOWS) return false
  return runSyncHidden('schtasks', ['/run', '/tn', TASK_NAME]) === 0
}

/** Что диспетчер задач записал про нашу запись: включена, выключена, метки нет. */
export async function startupApprovedState(): Promise<'enabled' | 'disabled' | 'missing'> {
  if (!IS_WINDOWS) return 'missing'
  const out = await run('reg', ['query', STARTUP_APPROVED_KEY, '/v', RUN_VALUE])
  if (out.code !== 0) return 'missing'
  const hex = /REG_BINARY\s+([0-9a-f]+)/i.exec(out.stdout)?.[1]
  if (!hex || hex.length < 2) return 'missing'
  return parseInt(hex.slice(0, 2), 16) % 2 === 0 ? 'enabled' : 'disabled'
}

/**
 * Человек выключил запись в диспетчере задач: запись в Run на месте, но
 * метка говорит «выключено». Отличие от «записи просто нет» важно: стёртую
 * запись при включённом тумблере честно пересоздать, а выключенную в
 * диспетчере — пересоздавать нельзя, это против воли человека.
 */
export async function autostartDisabledExternally(): Promise<boolean> {
  if (!IS_WINDOWS) return false
  const marker = await run('reg', ['query', RUN_KEY, '/v', RUN_VALUE])
  if (marker.code !== 0) return false
  return (await startupApprovedState()) === 'disabled'
}

export async function autostartEnabled(): Promise<boolean> {
  if (!IS_WINDOWS) return false
  // Триггер — запись в Run: без неё задача сама не стартует. Задачу тоже
  // считаем: у установок эпохи 1.0.9 она была сама триггером, и до сверки
  // при старте автозапуск обязан читаться как включённый.
  const marker = await run('reg', ['query', RUN_KEY, '/v', RUN_VALUE])
  if (marker.code === 0) {
    // Запись есть — но диспетчер задач мог её выключить, не стирая. Метка
    // в StartupApproved решает: «выключено» там значит выключено.
    return (await startupApprovedState()) !== 'disabled'
  }
  const task = await run('schtasks', ['/query', '/tn', TASK_NAME])
  return task.code === 0
}

// --------------------------------------------------------------- сеть

export interface PingResult {
  ok: boolean
  ms: number | null
  error: string
}

/** Пинг адреса. Таймаут в миллисекундах. */
export async function ping(host: string, timeoutMs = 2000): Promise<PingResult> {
  if (!IS_WINDOWS) return { ok: false, ms: null, error: 'ping доступен только в Windows' }
  const args = IS_WINDOWS ? ['-n', '1', '-w', String(timeoutMs), host] : ['-c', '1', host]
  const started = Date.now()
  const result = await run('ping', args, timeoutMs + 2000)
  if (result.code !== 0) return { ok: false, ms: null, error: 'нет ответа' }
  const output = `${result.stdout}${result.stderr}`
  const match = /(?:time|время)[=<]\s*(\d+)/i.exec(output)
  const ms = match ? Number(match[1]) : Date.now() - started
  return { ok: true, ms: Number.isFinite(ms) ? ms : null, error: '' }
}

export interface HttpResult {
  /** Ответил ли сайт так, как отвечает работающий сайт. */
  ok: boolean
  /** Код ответа: 200, 301, 403… Ноль — ответа не было. */
  status: number
  /** Код выхода curl: 28, 35… Ноль — запрос дошёл до ответа. */
  code: number
  /** Причина отказа словами. */
  error: string
}

/**
 * Что значит код выхода curl.
 *
 * Без расшифровки «curl: код 28» ничего не говорит: человек видит число и не
 * понимает, сайт заблокирован, сети нет или сертификат протух. А речь как раз
 * о разном: 28 — сайт не ответил вовсе (так ведёт себя закрытый сайт), 35 —
 * рукопожатие TLS разорвали (так ведёт себя закрытие по имени в SNI), 6 — имя
 * вообще не найдено.
 */
const CURL_ERRORS: Record<number, string> = {
  6: 'имя не найдено',
  7: 'соединение не установлено',
  28: 'нет ответа за отведённое время',
  35: 'рукопожатие TLS разорвано',
  52: 'пустой ответ',
  53: 'шифрование не согласовано',
  54: 'соединение сброшено',
  55: 'приём данных сорвался',
  56: 'приём данных сброшен',
  60: 'сертификат не проверяется',
  92: 'протокол HTTP/2 не согласован'
}

/** Пояснение коду выхода curl. */
export function curlError(code: number): string {
  return CURL_ERRORS[code] ?? `curl: код ${code}`
}

/** User-Agent браузера: без него часть сайтов отвечает отказом. */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

/**
 * Проверка сайта по-настоящему.
 *
 * Идёт настоящий GET-запрос с браузерным User-Agent, а не «голова» (-I):
 * многие сайты голову не отдают вовсе или отдают с ошибкой, хотя страница
 * открывается. Ровно это и путало диагностику: сайт живой, а программа
 * считала, что он закрыт, и выбирала по результатам странную стратегию.
 *
 * Различаем три разных случая, потому что они значат разное:
 *   • ответ пришёл (любой код) — сайт доступен, дальше дело сервера;
 *   • запрос сорвался (28, 35, 54…) — сайт закрыт;
 *   • 4xx/5xx — сайт ответил, но не тем, что мы просили: это не блокировка.
 */
export async function httpCheck(url: string, timeoutMs = 6000): Promise<HttpResult> {
  const seconds = String(Math.max(2, Math.ceil(timeoutMs / 1000)))
  const result = await run(
    'curl.exe',
    [
      '-s',
      '-L',
      '-A',
      USER_AGENT,
      '--connect-timeout',
      seconds,
      '-m',
      seconds,
      '-o',
      'NUL',
      '-w',
      '%{http_code}',
      url
    ],
    timeoutMs + 3000
  )
  const status = Number(result.stdout.trim().split(/\s+/).pop())
  const code = result.code === 0 ? 0 : result.code
  const verdict = httpVerdict(code, status)
  return {
    ok: verdict.ok,
    status: Number.isFinite(status) && status > 0 ? status : 0,
    code,
    error: verdict.error
  }
}

/**
 * Открылся ли сайт по итогу запроса.
 *
 * Любой код ответа — сайт открылся. Даже 404: он значит, что рукопожатие TLS
  // и сам запрос прошли, провайдер в канал не влез, а «не тем ответил» — уже
  // забота сервера. Ровно так считает и проверка самого пакета (utils/test
  // zapret.ps1): там «HTTP:OK» — это успешный запуск curl, а не код 200.
  //
  // Прежняя правила «статус >= 400 — сайт закрыт» объявляла битыми живые
  // страницы: корни cdn.discordapp.com, i.ytimg.com, redirector.googlevideo.com
  // и www.gstatic.com отдают 403/404 всегда, и стратегия получала 65 % там, где
  // проверка пакета показывала 100 % и все OK. Отсюда и расхождение, и «нерабочие»
  // стратегии, которые на самом деле работали.
  //
  // Отдельной функцией — чтобы правило можно было проверить тестом: curl.exe в
  // песочнице нет, а поведение «404 значит ок» проверять обязательно.
 */
export function httpVerdict(exitCode: number, status: number): { ok: boolean; error: string } {
  // curl не дотянулся: таймаут (28), обрыв на сертификате (35), сброс (54).
  if (exitCode !== 0) return { ok: false, error: curlError(exitCode) }
  if (!Number.isFinite(status) || status <= 0) return { ok: false, error: 'ответа нет' }
  return { ok: true, error: '' }
}

/**
 * PID всех процессов, у которых в пути к exe есть эта подстрока.
 *
 * Зачем: TgWsProxy в портативном режиме распаковывает копию себя, и процесс,
 * который остаётся висеть в трее, называется не так, как файл, который мы
 * запустили. Гасить по имени запущенного файла бесполезно — надо по пути.
 */
export async function pidsByPathNeedle(needle: string, fresh = false): Promise<number[]> {
  if (!IS_WINDOWS || !needle) return []
  // Смотрим в командную строку снимка: путь к программе — её начало. Раньше на
  // это уходил отдельный PowerShell с перебором всех процессов.
  const rows = await processRows(fresh)
  return rows.filter((row) => row.command.includes(needle)).map((row) => row.pid)
}

/** PID всех процессов, которые слушают порт. */
export async function pidsByPort(port: number): Promise<number[]> {
  if (!IS_WINDOWS || !Number.isFinite(port) || port <= 0) return []
  const result = await run('netstat', ['-ano'], 20000)
  return parseNetstatPids(result.stdout, port)
}

/** Достаёт числа из вывода команды, по одному PID на строку. */
export function readPids(text: string): number[] {
  return text
    .split(/\r?\n/)
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isFinite(pid) && pid > 0)
}

/**
 * Разбирает вывод `netstat -ano` и отдаёт PID, слушающие порт.
 *
 * Строка выглядит так:
 *   TCP    127.0.0.1:1443    0.0.0.0:0    LISTENING    4812
 * Смотрим только LISTENING: иначе порт на той стороне чужого соединения тоже
 * попал бы в ответ, и программа гасила бы не те процессы.
 *
 * Отдельной функцией — чтобы правило разбора проверялось тестом: netstat в
 * песочнице нет, а ошибка здесь значит «гасим не тех».
 */
export function parseNetstatPids(text: string, port: number): number[] {
  const pids = new Set<number>()
  const marker = `:${port}`
  const NL = String.fromCharCode(10)
  for (const line of text.split(NL)) {
    // Столбцы netstat: протокол, локальный адрес, внешний адрес, состояние, PID.
    const columns = line.trim().split(/ +/).filter(Boolean)
    if (columns.length < 5) continue
    if (!/LISTENING/i.test(columns[3])) continue
    // Слушаем мы свой локальный адрес: порт на той стороне чужого соединения
    // не считаем — иначе программа гасила бы не те процессы.
    if (!columns[1].endsWith(marker)) continue
    const pid = Number(columns[columns.length - 1])
    if (Number.isFinite(pid) && pid > 0) pids.add(pid)
  }
  return [...pids]
}

/**
 * Запускает процесс «отвязанным»: переживёт закрытие программы, если она
 * перестанет за ним следить.
 *
 * Нужен для компонентов: winws.exe и TgWsProxy должны продолжать работать,
 * пока программа перезапускается.
 */
export function spawnDetached(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): ChildProcess {
  return spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    windowsHide: true,
    detached: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** Список строк в виде PowerShell-массива: @('a','b'). */
function psList(items: string[]): string {
  return `@(${items.map((item) => `'${item.replace(/'/g, "''")}'`).join(',')})`
}

/**
 * Путь в одинарных кавычках PowerShell. Апостроф в имени пользователя
 * («C:\\Users\\O'Brien\\…») без удвоения рвал весь скрипт: дозорный,
 * помощник задания и помощник окна молча не запускались вовсе.
 */
function psQuote(text: string): string {
  return `'${text.replace(/'/g, "''")}'`
}

// ------------------------------------------------------ задание Windows (job)

/**
 * Версия сборки-помощника.
 *
 * Меняем, когда меняется исходник: имя файла — единственное, чем отличается
 * свежая сборка от устаревшей, оставшейся в temp от прошлой версии программы.
 */
export const JOB_HELPER_VERSION = 'v1'

/**
 * Исходник сборки-помощника на C#: из неё дозорный достаёт задание Windows.
 *
 * Задание (job object) — то самое средство, которого не хватало. Дерево
 * процессов здесь не помощник: TgWsProxy в портативном режиме распаковывает
 * копию себя и выходит, копия теряет родителя и покидает наше дерево — снятие
 * задачи её не задевает. А участник задания остаётся участником, кто бы ни был
 * его родителем: задание наследуется детьми и переживает выход родителя.
 *
 * С меткой KILL_ON_JOB_CLOSE система сама гасит всех участников, когда
 * закрывается последний дескриптор задания — то есть в ту же секунду, когда
 * гаснет держащий его дозорный. Ни одна наша строчка при этом не срабатывает:
 * гасит ядро, и гасит безотказно.
 *
 * Дозорный — дитя программы, поэтому «Завершить задачу» убирает и его. Это и
 * есть спусковой крючок: дескриптор закрылся — задание рассыпалось — копия
 * TgWsProxy умерла вместе с ним.
 */
export const JOB_HELPER_SOURCE = `using System;
using System.Runtime.InteropServices;

public class HubJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref JOBOBJECT_EXTENDED_LIMIT_INFORMATION info, uint size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private const int JobObjectExtendedLimitInformation = 9;
    private const uint KillOnJobClose = 0x2000;
    private const uint SetQuota = 0x0100;
    private const uint Terminate = 0x0001;
    private const uint QueryLimitedInformation = 0x1000;

    public static IntPtr Create()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return IntPtr.Zero;
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = KillOnJobClose;
        uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size))
        {
            CloseHandle(job);
            return IntPtr.Zero;
        }
        return job;
    }

    public static bool Assign(IntPtr job, int pid)
    {
        IntPtr process = OpenProcess(SetQuota | Terminate | QueryLimitedInformation, false, pid);
        if (process == IntPtr.Zero) return false;
        try { return AssignProcessToJobObject(job, process); }
        finally { CloseHandle(process); }
    }

    public static bool Release(IntPtr job)
    {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0;
        uint size = (uint)Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        return SetInformationJobObject(job, JobObjectExtendedLimitInformation, ref info, size);
    }
}
`

/** Путь к исходнику сборки-помощника. */
export function jobHelperSourcePath(): string {
  return path.join(os.tmpdir(), `ZapretHub.HubJob.${JOB_HELPER_VERSION}.cs`)
}

/** Путь к скомпилированной сборке-помощнику. */
export function jobHelperAssemblyPath(): string {
  return path.join(os.tmpdir(), `ZapretHub.HubJob.${JOB_HELPER_VERSION}.dll`)
}

/** Кладёт исходник сборки-помощника в temp. Пустая строка — не записалось. */
export function writeJobHelper(): string {
  const target = jobHelperSourcePath()
  try {
    fs.writeFileSync(target, JOB_HELPER_SOURCE, 'utf8')
    return target
  } catch {
    return ''
  }
}

/**
 * Компилирует сборку-помощника заранее, не дожидаясь первого компонента.
 *
 * Компиляция занимает секунду-две. Если делать её в момент запуска компонента,
 * всё это время распакованная копия TgWsProxy живёт без задания: снятая задача
 * в эту секунду — и прокси опять висит в трее. Поэтому готовим сборку сразу
 * после старта программы, чтобы дозорный поднимался за доли секунды.
 */
export function warmUpJobHelper(): void {
  if (!IS_WINDOWS) return
  const source = writeJobHelper()
  if (!source) return
  const assembly = jobHelperAssemblyPath()
  let ready = false
  try {
    ready = fs.existsSync(assembly)
  } catch {
    /* проверить не вышло — всё равно попробуем */
  }
  if (ready) return
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    `if(-not (Test-Path -LiteralPath ${psQuote(assembly)})){`,
    `Add-Type -LiteralPath ${psQuote(source)} -OutputAssembly ${psQuote(assembly)}`,
    '}'
  ].join('\n')
  try {
    spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, detached: true, stdio: 'ignore' }
    ).unref()
  } catch {
    /* нет PowerShell — дозорный соберёт сборку сам, просто не сразу */
  }
}

/**
 * Помощник окна: маленькая сборка на C#, снимающая с окна запрет UIPI.
 *
 * Программа всегда запускается от имени администратора — без этого winws.exe
 * не работает вовсе. А оболочка Windows — список окон по Alt+Tab, панель
 * задач, «Просмотр задач» — работает обычными правами. Между разными уровнями
 * прав стоит UIPI: сообщения от программы с меньшими правами окну с большими
 * не доставляются, и WM_CLOSE в их числе. Поэтому «Закрыть» из списка окон до
 * программы не доходило: Windows видела живое окно, объявляла программу
 * «не отвечающей» и снимала задачу. Снятая задача — это гибель сразу, без
 * всякого выхода: компоненты остаются работать, а при следующем запуске обход
 * не включается, потому что фильтр WinDivert занят прежней копией winws.
 *
 * ChangeWindowMessageFilterEx открывает окну ровно два сообщения — «закрыть» и
 * команду окна, — и оболочка снова может закрыть программу по-человечески.
 */
export const WINDOW_HELPER_VERSION = 'v1'

export const WINDOW_HELPER_SOURCE = `using System;
using System.Runtime.InteropServices;

public class HubWindow
{
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool ChangeWindowMessageFilterEx(IntPtr hWnd, uint message, uint action, IntPtr changeInfo);

    private const uint WM_CLOSE = 0x0010;
    private const uint WM_SYSCOMMAND = 0x0112;
    private const uint MSGFLT_ALLOW = 1;

    /**
     * Открывает окно для закрытия от оболочки Windows.
     *
     * Возвращает, что удалось: 1 — пропущен WM_CLOSE, 2 — WM_SYSCOMMAND.
     */
    public static int Open(IntPtr hWnd)
    {
        if (hWnd == IntPtr.Zero) return 0;
        int done = 0;
        if (ChangeWindowMessageFilterEx(hWnd, WM_CLOSE, MSGFLT_ALLOW, IntPtr.Zero)) done += 1;
        if (ChangeWindowMessageFilterEx(hWnd, WM_SYSCOMMAND, MSGFLT_ALLOW, IntPtr.Zero)) done += 2;
        return done;
    }
}
`

/** Путь к исходнику помощника окна. */
export function windowHelperSourcePath(): string {
  return path.join(os.tmpdir(), `ZapretHub.HubWindow.${WINDOW_HELPER_VERSION}.cs`)
}

/** Путь к собранному помощнику окна. */
export function windowHelperAssemblyPath(): string {
  return path.join(os.tmpdir(), `ZapretHub.HubWindow.${WINDOW_HELPER_VERSION}.dll`)
}

/** Кладёт исходник помощника окна в temp. Пустая строка — не записалось. */
export function writeWindowHelper(): string {
  const target = windowHelperSourcePath()
  try {
    fs.writeFileSync(target, WINDOW_HELPER_SOURCE, 'utf8')
    return target
  } catch {
    return ''
  }
}

/** Номер окна Windows строкой: его и подставляем в сценарий. */
export function windowHandleText(handle: Buffer): string {
  if (handle.length >= 8) return handle.readBigUInt64LE(0).toString(16)
  if (handle.length >= 4) return String(handle.readUInt32LE(0))
  return ''
}

/**
 * Открывает окно для закрытия от оболочки Windows.
 *
 * Делается один раз, при создании окна, и в фоне: сборка на C# компилируется
 * секунду-две, а окно должно появиться сразу. Неудача здесь не страшна —
 * программа просто останется такой, какой была, — но ответ помощника уходит в
 * журнал: по нему видно, дошло ли дело до Windows.
 */
export function openWindowToShell(
  handle: Buffer,
  onDone?: (text: string) => void
): ChildProcess | null {
  if (!IS_WINDOWS) return null
  const id = windowHandleText(handle)
  if (!id) return null
  const source = writeWindowHelper()
  if (!source) return null
  const assembly = windowHelperAssemblyPath()
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    `$cs=${psQuote(source)}`,
    `$dll=${psQuote(assembly)}`,
    `if(-not (Test-Path -LiteralPath $dll)){ Add-Type -LiteralPath $cs -OutputAssembly $dll }`,
    `if(Test-Path -LiteralPath $dll){ Add-Type -LiteralPath $dll -ErrorAction Stop }`,
    'else { Add-Type -LiteralPath $cs -ErrorAction Stop }',
    `$hwnd = [IntPtr]::new([Convert]::ToInt64('${id}', 16))`,
    'Write-Output ([HubWindow]::Open($hwnd))'
  ].join('\n')

  let file = ''
  try {
    file = path.join(os.tmpdir(), `ZapretHub.Window.${process.pid}.ps1`)
    // BOM: PowerShell 5.1 без метки читает файл в системной кодировке.
    fs.writeFileSync(file, `\ufeff${script}`, 'utf8')
    cleanupTempFiles([file])
  } catch {
    return null
  }

  try {
    const child = spawn('powershell.exe', [...PS_FILE_ARGS, file], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    child.unref()
    let answer = ''
    child.stdout?.on('data', (chunk) => {
      answer += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      answer += String(chunk)
    })
    child.on('close', () => {
      onDone?.(answer.trim())
    })
    return child
  } catch {
    return null
  }
}

/** Путь к метке «компонент отпущен, гасить не надо». */
export function releaseFlagPath(key: string): string {
  return path.join(os.tmpdir(), `ZapretHub.Release.${key}.${process.pid}.flag`)
}

/**
 * Кладёт метку «этот компонент больше не под присмотром».
 *
 * Дозорный читает её в ту секунду, когда программа исчезла: если метка есть,
 * он снимает с задания гасящую метку и выходит, оставляя компонент работать.
 * Без неё перезапуск программы гасил бы обходы: дозорный принял бы исчезновение
 * программы за аварию.
 */
export function writeReleaseFlag(key: string): string {
  const target = releaseFlagPath(key)
  try {
    fs.writeFileSync(target, '1', 'utf8')
    return target
  } catch {
    return ''
  }
}

/**
 * Убирает метку «компонент отпущен».
 *
 * Метка лежит в temp и доживает до конца сеанса. Если её не стереть, новый
 * дозорный найдёт чужую метку и откажется гасить компонент: снятая задача
 * снова оставит прокси висеть. Поэтому каждый новый дозорный начинает с
 * чистого листа.
 */
export function clearReleaseFlag(key: string): void {
  try {
    fs.rmSync(releaseFlagPath(key), { force: true })
  } catch {
    /* метки и не было */
  }
}

/** Убирает из temp старые сценарии дозорных и старые метки. */
function cleanupTempFiles(keep: string[]): void {
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!/^ZapretHub\.(Guardian\..*\.ps1|Window\..*\.ps1|Release\..*\.flag)$/.test(name)) continue
      const full = path.join(os.tmpdir(), name)
      if (keep.includes(full)) continue
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > 6 * 3600 * 1000) fs.unlinkSync(full)
      } catch {
        /* файл занят или уже убран */
      }
    }
  } catch {
    /* temp недоступен — не до уборки */
  }
}

export interface GuardianOptions {
  /** Ключ компонента: по нему имя сценария в temp. */
  key: string
  /** PID программы: пока он жив, компонент работает. */
  hubPid: number
  /** PID, с которых компонент запускали. */
  victims: number[]
  /** Имена образов: TgWsProxy_windows, winws — без .exe. */
  images?: string[]
  /** Подстроки в пути: распакованная копия называется иначе, путь тот же. */
  needles?: string[]
  /** Порты, которые компонент слушает. */
  ports?: number[]
  /** Гасить компонент, когда программа исчезла. */
  killOnExit: boolean
  /**
   * Службы драйвера фильтра (WinDivert), которых дозорный дожидается после
   * добития компонента.
   *
   * Программу прибили вслепую (диспетчер задач, taskkill) → дозорный добил
   * winws силой. Ядро отпускает фильтр не мгновенно, и если winws умер
   * посреди обмена, служба драйвера застревает в STOP_PENDING: следующий
   * запуск программы вечно смотрит на «фильтр занят». Дождавшись остановки
   * драйвера здесь, дозорный оставляет систему чистой даже после жёсткого
   * снятия программы.
   */
  driverServices?: string[]
  /** Куда писать разбор полётов. */
  logPath?: string
}

/** Аргументы, с которыми запускаем PowerShell по файлу, а не по командной строке. */
const PS_FILE_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle',
  'Hidden',
  '-ExecutionPolicy',
  'Bypass',
  '-File'
]

/**
 * Сценарий дозорного на PowerShell.
 *
 * Дозорный делает две вещи. Первая — держит задание Windows, в которое принял
 * компонент: пока дескриптор задания жив, компонент работает, а как только
 * дескриптор закроется, система сама погасит всех участников задания. Закрывает
 * его всё, что угодно: выход самого дозорного по любой причине, а чаще всего —
 * снятая задача в диспетчере, которая гасит программу вместе с детьми, и
 * дозорного в том числе.
 *
 * Вторая — подбирает в задание всё, что появилось после запуска. TgWsProxy
 * распаковывает копию себя через секунду после старта, и копию надо принять:
 * по номеру она уже не наш (запущенный нами процесс успел выйти), зато её
 * видно по имени образа, по подстроке в пути и по порту.
 *
 * И сверх того — старое добивание taskkill: если программу сняли так, что
 * дозорный выжил, он всё равно погасит компонент сам.
 */
export function guardianScript(options: GuardianOptions): string {
  const images = (options.images ?? []).filter(Boolean)
  const needles = (options.needles ?? []).filter(Boolean)
  const ports = (options.ports ?? []).filter((port) => Number.isFinite(port) && port > 0)
  const driverServices = (options.driverServices ?? []).filter(Boolean)
  const log = options.logPath ?? ''
  const source = jobHelperSourcePath()
  const assembly = jobHelperAssemblyPath()
  const flag = releaseFlagPath(options.key)

  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$log=${psQuote(log)}`,
    `$cs=${psQuote(source)}`,
    `$dll=${psQuote(assembly)}`,
    `$flag=${psQuote(flag)}`,
    `$self=${psQuote(process.execPath)}`,
    // Момент гибели программы. Пока она жива — далёкое будущее, и фильтр по
    // времени никого не отсекает. Как только программа исчезла — это рубеж:
    // winws, поднятый ПОСЛЕ неё, принадлежит новой копии программы, и дозорный
    // не смеет его трогать. Без этого умирающий дозорный добивал уже новый
    // обход, если человек перезапустил программу сразу.
    '$diedAt=[DateTime]::MaxValue',
    `$hub=${options.hubPid}`,
    `$victims=${psList(options.victims.map(String))}`,
    `$images=${psList(images)}`,
    `$needles=${psList(needles)}`,
    `$ports=${psList(ports.map(String))}`,
    `$drvSvcs=${psList(driverServices)}`,
    `$wantKill=${options.killOnExit ? 1 : 0}`,
    // Запись в журнал. Перед первым запуском подчищаем разросшийся файл: он
    // копится от сессии к сессии и без этого распухает до мегабайт.
    'function glog($m){',
    '  try{',
    "    if((Get-Item -LiteralPath $log -ErrorAction SilentlyContinue).Length -gt 524288){ Set-Content -LiteralPath $log -Value '' -Encoding UTF8 }",
    "    Add-Content -LiteralPath $log -Value ((Get-Date -Format 'HH:mm:ss') + ' ' + $m) -Encoding UTF8",
    '  }catch{}',
    '}',
    // Кто слушает порт. netstat, а не Get-NetTCPConnection: тот перебирает
    // все соединения в системе и на загруженной машине думает десятки
    // секунд. Дозорный, застрявший в нём, не замечал, что программы уже нет,
    // и ничего не гасил — ровно это и выглядело как «дозорный не работает».
    // Строка выглядит так:
    //   TCP    127.0.0.1:1443    0.0.0.0:0    LISTENING    4812
    'function pidsOnPort($pt){',
    '  $out=@()',
    '  foreach($line in (netstat -ano -p tcp)){',
    "    if($line -notmatch 'LISTENING'){ continue }",
    "    $cols = ($line.Trim() -split '\\s+')",
    '    if($cols.Count -lt 5){ continue }',
    "    if(-not $cols[1].EndsWith(':' + $pt)){ continue }",
    '    $p = 0',
    "    if([int]::TryParse($cols[4], [ref]$p) -and $p -gt 0){ $out += $p }",
    '  }',
    '  return $out',
    '}',
    // Все, кто похож на наш компонент, четырьмя способами. Ни себя, ни саму
    // программу, ни её окна в это число не берём никогда: задание закрывается
    // гашением всех участников, и чужой процесс внутри — это уже поломка.
    // Окна программы — тот же самый ZapretHub.exe, просто с другими номерами,
    // поэтому мало убрать один номер программы: убираем весь исполняемый файл.
    'function candidates(){',
    '  $all=@()',
    '  $all+=$victims',
    '  foreach($n in $images){ $all+=(Get-Process -Name $n -ErrorAction SilentlyContinue | Where-Object { $_.Path -ne $self } | Select-Object -ExpandProperty Id) }',
    '  foreach($nd in $needles){ $all+=(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "*$nd*" -and $_.Path -ne $self } | Select-Object -ExpandProperty Id) }',
    '  foreach($pt in $ports){ $all+=(pidsOnPort $pt) }',
    // Мёртвые номера в ответ не берём. Иначе «гасить больше нечего» не
    // наступает никогда: номер запущенного нами процесса известен всегда,
    // даже когда сам процесс давно убит, и добивание крутилось бы до конца
    // отведённого срока, вместо того чтобы закончить после первого прохода.
    '  return ($all | Where-Object { $_ -gt 0 -and $_ -ne $hub -and $_ -ne $PID } | Sort-Object -Unique | Where-Object { $pr=Get-Process -Id $_ -ErrorAction SilentlyContinue; $pr -and $pr.StartTime -le $diedAt })',
    '}',
    // Гасим только через candidates(): там отрезано всё, что родилось после
    // гибели программы. Прямое «taskkill /IM winws.exe» било бы по всей
    // системе — включая свежий winws новой копии программы и чужие установки
    // zapret вообще без нашей программы.
    'function killAll(){',
    '  foreach($p in (candidates)){ taskkill /PID $p /T /F | Out-Null }',
    '}',
    // Задание. Сборку берём готовой (её скомпилировали при старте программы),
    // а нет — собираем сами прямо сейчас.
    '$job=0',
    'try{',
    "  if(-not (Test-Path -LiteralPath $dll)){ Add-Type -LiteralPath $cs -OutputAssembly $dll -ErrorAction SilentlyContinue }",
    "  if(Test-Path -LiteralPath $dll){ Add-Type -LiteralPath $dll -ErrorAction Stop }",
    "  else { Add-Type -LiteralPath $cs -ErrorAction Stop }",
    '  $job=[HubJob]::Create()',
    '}catch{',
    "  glog ('нет задания: ' + $_.Exception.Message)",
    '  $job=0',
    '}',
    "glog ('дозорный встал: задание=' + $job + ' номера=' + ($victims -join ',') + ' образы=' + ($images -join ','))",
    '$adopted=@{}',
    // Сторожим программу. Проверяем её каждые 300 мс, а подбор компонентов
    // делаем по своему расписанию: он перебирает процессы и потому дороже.
    // Часто — первые пятнадцать проходов, пока TgWsProxy распаковывает копию;
    // потом изредка, чтобы не жечь процессор зря.
    '$lastAdopt=0',
    '$every=1000',
    '$pass=0',
    'while(1){',
    '  if(-not (Get-Process -Id $hub -ErrorAction SilentlyContinue)){ $diedAt=Get-Date; break }',
    '  $now=[Environment]::TickCount',
    '  if($now - $lastAdopt -ge $every){',
    '    $t0=[Environment]::TickCount',
    '    $pass++',
    '    if($job -ne 0){',
    '      foreach($p in (candidates)){',
    '        if($adopted[$p]){ continue }',
    "        if([HubJob]::Assign($job,[int]$p)){ $adopted[$p]=1; glog ('принял ' + $p) }",
    '      }',
    '    }',
    '    $spent=[Environment]::TickCount-$t0',
    "    if($pass -le 15 -or $spent -gt 800){ glog ('подбор ' + $pass + ': ' + $spent + ' мс') }",
    '    $lastAdopt=[Environment]::TickCount',
    '    if($pass -ge 15){ $every=20000 }',
    '  }',
    '  Start-Sleep -Milliseconds 300',
    '}',
    "glog 'программы нет'",
    // Гасить или отпустить. Раз программа исчезла — обходы гасим всегда:
    // закрытая программа не оставляет winws без хозяина. Единственное
    // исключение — метка «отпущен»: её кладут при перезапуске и обновлении
    // программы, когда обход должен выжить.
    '$kill=$wantKill',
    "if(Test-Path -LiteralPath $flag){ $kill=0; glog 'компонент отпущен' }",
    'if($kill -eq 1){',
    // Гасим несколькими проходами: процесс может умирать не сразу, а у
    // TgWsProxy есть сторож, который поднимает его заново.
    '  $deadline=[Environment]::TickCount+12000',
    '  $round=0',
    '  while([Environment]::TickCount -lt $deadline){',
    '    $round++',
    '    killAll',
    '    if(@(candidates).Count -eq 0){ break }',
    '    Start-Sleep -Milliseconds 600',
    '  }',
    "  glog ('добил сам, проходов: ' + $round)",
    // Программу прибили вслепую (диспетчер задач, taskkill) → winws добит
    // силой. Ядро отпускает фильтр не мгновенно, и служба драйвера может
    // застрять в STOP_PENDING: следующий запуск вечно смотрел бы на «фильтр
    // занят». Ждём остановки драйвера и подталкиваем её — так система
    // остаётся чистой даже после жёсткого снятия программы. Только в ветке
    // добития: отпущенный компонент живёт, и драйвер под ним не трогают.
    ...(driverServices.length > 0
      ? [
          '  foreach($svc in $drvSvcs){',
          '    $dl=[Environment]::TickCount+8000',
          '    while([Environment]::TickCount -lt $dl){',
          '      $st=(sc.exe query $svc | Out-String)',
          // Службы нет вовсе или она уже стоит — фильтр свободен.
          "      if($st -notmatch 'STATE' -or $st -match 'STOPPED'){ break }",
          // RUNNING без живого winws и STOP_PENDING — подталкиваем остановкой.
          "      if($st -match 'STOP_PENDING|RUNNING'){ sc.exe stop $svc | Out-Null }",
          '      Start-Sleep -Milliseconds 400',
          '    }',
          '    $fin=(sc.exe query $svc | Out-String)',
          "    if($fin -match 'STOP_PENDING'){ glog ('драйвер ' + $svc + ' не остановился за 8 с') }",
          '  }',
          "  glog 'драйвер фильтра отпущен'"
        ]
      : []),
    '}else{',
    "  if($job -ne 0){ [HubJob]::Release($job) | Out-Null; glog 'задание снято, компонент живёт' }",
    '}',
    'exit'
  ].join('\n')
}

/**
 * Кладёт сценарий дозорного в temp и отдаёт путь к нему.
 *
 * Файлом, а не командной строкой: сценарий длинный, а в командной строке и
 * длина ограничена, и кавычки приходится экранировать дважды — на каждом таком
 * экранировании дозорный ломался. Пишем с BOM: PowerShell 5.1 без метки читает
 * файл в системной кодировке, и кириллица в журнале превращается в кракозябры.
 */
export function writeGuardianScript(key: string, script: string): string {
  const file = path.join(os.tmpdir(), `ZapretHub.Guardian.${key}.${process.pid}.ps1`)
  try {
    fs.writeFileSync(file, `﻿${script}`, 'utf8')
    cleanupTempFiles([file])
    return file
  } catch {
    return ''
  }
}

/**
 * Поднимает дозорного: отдельный PowerShell, который держит задание Windows с
 * компонентом внутри и гасит компонент, если программу убьют вслепую.
 */
export function spawnGuardian(options: GuardianOptions): ChildProcess | null {
  if (!IS_WINDOWS) return null
  const victims = options.victims.filter((pid) => Number.isFinite(pid) && pid > 0)
  if (victims.length === 0) return null
  const script = guardianScript({ ...options, victims })
  const file = writeGuardianScript(options.key, script)
  if (!file) return null
  try {
    return spawn('powershell.exe', [...PS_FILE_ARGS, file], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore'
    })
  } catch {
    return null
  }
}
