/**
 * Обновление компонентов и самой программы.
 *
 * Оба источника — GitHub Releases. Программа сама себя не перезаписывает
 * (exe занят, пока программа работает), поэтому для обновления себя она
 * скачивает установщик и запускает его, остановив компоненты: иначе файлы
 * компонентов заняты winws.exe.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app, shell } from 'electron'
import type {
  AppUpdateInfo,
  ComponentKey,
  ComponentRelease,
  ComponentVersion,
  UpdateInfo,
  UpdateProgress
} from '@shared/contract'
import { BACKUPS_DIR } from './paths'
import { configStore, dueForCheck, tmpDir } from './config'
import { emit } from './ipc'
import { logger } from './logger'
import { relaunchArgs, writeUpdateFlag } from './updated'
import { ZapretComponent } from './zapret'
import { TgWsComponent, EXE_NAME } from './tgws'

const GITHUB_API = 'https://api.github.com'

export const REPOS: Record<ComponentKey, string> = {
  zapret: 'Flowseal/zapret-discord-youtube',
  tgws: 'Flowseal/tg-ws-proxy'
}

export const APP_REPO = 'kudasai012/ZapretHub'

interface GitHubAsset {
  name: string
  browser_download_url: string
  size: number
}

interface GitHubRelease {
  tag_name: string
  html_url: string
  body: string
  published_at: string
  assets: GitHubAsset[]
}

/** Сравнение версий: «1.10.2» больше «1.9.3». */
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

/** Запрос к GitHub API. */
async function github<T>(endpoint: string): Promise<T> {
  const url = `${GITHUB_API}${endpoint}`
  const args = [
    '-s', '-L', '-f', '-m', '25',
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'User-Agent: ZapretHub',
    url
  ]

  const { execFile } = require('node:child_process') as typeof import('node:child_process')
  const { promisify } = require('node:util') as typeof import('node:util')
  const run = promisify(execFile)
  const { stdout } = await run('curl.exe', args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  return JSON.parse(stdout) as T
}

/** Файлы релиза — пустой список, если их нет. */
function assets(release: GitHubRelease | null): GitHubAsset[] {
  return release && Array.isArray(release.assets) ? release.assets : []
}

async function latestRelease(repo: string): Promise<GitHubRelease | null> {
  try {
    const release = await github<GitHubRelease>(`/repos/${repo}/releases/latest`)
    // без tag_name и без файлов это не релиз, а ответ об ошибке — например,
    // 404, если репозиторий переехал. Раньше такой ответ доходил до
    // release.assets.find(...) и ронял обновление с «Cannot read properties
    // of undefined».
    if (!release?.tag_name || !Array.isArray(release.assets)) return null
    return release
  } catch (error) {
    logger.write(`[updater] не удалось получить релиз ${repo}: ${String(error)}`)
    return null
  }
}

/** Релиз по точному тегу: нужен, когда человек выбрал версию сам. */
async function releaseByTag(repo: string, tag: string): Promise<GitHubRelease | null> {
  try {
    const release = await github<GitHubRelease>(
      `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
    )
    if (!release?.tag_name || !Array.isArray(release.assets)) return null
    return release
  } catch (error) {
    logger.write(`[updater] не удалось получить релиз ${repo}@${tag}: ${String(error)}`)
    return null
  }
}

/**
 * Версии компонента для выбора: последние 20 релизов с файлами.
 *
 * Релиз без файлов пропускаем: ставить из него нечего, и строка-пустышка в
 * списке только сбивала бы. Тег возвращаем без v — версии в программе
 * сравниваются и показываются именно так.
 */
export async function listComponentVersions(key: ComponentKey, page = 1): Promise<ComponentRelease[]> {
  try {
    const releases = await github<GitHubRelease[]>(`/repos/${REPOS[key]}/releases?per_page=20&page=${page}`)
    if (!Array.isArray(releases)) return []
    return releases
      .filter((release) => release?.tag_name && Array.isArray(release.assets) && release.assets.length > 0)
      .map((release) => ({
        tag: release.tag_name.replace(/^v/, ''),
        publishedAt: typeof release.published_at === 'string' ? release.published_at : ''
      }))
  } catch (error) {
    logger.write(`[updater] не удалось получить список версий ${REPOS[key]}: ${String(error)}`)
    return []
  }
}

/**
 * Точный поиск версии по тегу: человек вводит «2.0.0» или «v2.0.0», а релиз
 * может называться и так, и так — пробуем оба написания.
 */
export async function findComponentVersion(key: ComponentKey, tag: string): Promise<ComponentRelease | null> {
  const wanted = tag.trim().replace(/^v/, '')
  if (!wanted) return null
  for (const candidate of [wanted, `v${wanted}`]) {
    const release = await releaseByTag(REPOS[key], candidate)
    if (release && Array.isArray(release.assets) && release.assets.length > 0) {
      return {
        tag: release.tag_name.replace(/^v/, ''),
        publishedAt: typeof release.published_at === 'string' ? release.published_at : ''
      }
    }
  }
  return null
}

/**
 * Последние версии, которые удалось увидеть на GitHub в этой работе программы.
 *
 * Помним по компоненту отдельно и только до перезапуска: недельной давности
 * сведения назвать «последними» нельзя, поэтому при каждом запуске таблица
 * пуста, пока проверка не пройдёт заново.
 */
const lastSeen: Record<ComponentKey, string> = { zapret: '', tgws: '' }

/**
 * Что известно о версиях компонентов прямо сейчас.
 *
 * Отвечает и тогда, когда проверка не проводилась: тогда known ложь, и
 * интерфейс не имеет права называть версию ни свежей, ни устаревшей.
 */
export function componentVersions(
  zapret: ZapretComponent,
  tgws: TgWsComponent
): ComponentVersion[] {
  const current: Record<ComponentKey, string> = {
    zapret: zapret.version() ?? '',
    tgws: tgws.version() ?? ''
  }
  return (['zapret', 'tgws'] as ComponentKey[]).map((key) => {
    const latest = lastSeen[key]
    const installed = current[key]
    return {
      key,
      current: installed,
      latest,
      known: latest !== '',
      hasUpdate: latest !== '' && installed !== '' && compareVersions(latest, installed) > 0
    }
  })
}

/** Ищет обновления компонентов. */
export async function checkComponents(
  zapret: ZapretComponent,
  tgws: TgWsComponent,
  force = false
): Promise<UpdateInfo[]> {
  if (!force && !dueForCheck(configStore.get().updates.lastCheck)) return []
  if (!force && !configStore.get().updates.autoCheck) return []

  configStore.get().updates.lastCheck = Date.now() / 1000
  configStore.save()

  const found: UpdateInfo[] = []
  const current: Record<ComponentKey, string> = {
    zapret: zapret.version() ?? '0',
    tgws: tgws.version() ?? '0'
  }

  for (const key of ['zapret', 'tgws'] as ComponentKey[]) {
    const release = await latestRelease(REPOS[key])
    if (!release?.tag_name) continue
    const latest = release.tag_name.replace(/^v/, '')
    // запоминаем и равную версию: иначе «проверили — всё свежее» не отличить
    // от «проверить не удалось»
    lastSeen[key] = latest
    if (compareVersions(latest, current[key]) > 0) {
      found.push({
        key,
        current: current[key],
        latest,
        url: release.html_url,
        notes: (release.body ?? '').slice(0, 4000)
      })
    }
  }
  return found
}

/** Ищет обновление самой программы. */
export async function checkApp(force = false): Promise<AppUpdateInfo | null> {
  if (!force && !configStore.get().updates.autoCheck) return null
  const release = await latestRelease(APP_REPO)
  if (!release?.tag_name) return null
  const latest = release.tag_name.replace(/^v/, '')
  const current = app.getVersion()
  if (compareVersions(latest, current) <= 0) return null
  return {
    current,
    latest,
    url: release.html_url,
    notes: (release.body ?? '').slice(0, 4000),
    publishedAt: release.published_at ?? ''
  }
}

export type ProgressFn = (percent: number, stage: UpdateProgress['stage'], message: string) => void

/**
 * Скачивает файл через curl и сообщает проценты.
 *
 * Проценты берём из вывода самого curl, а не выдумываем: он пишет ход дела
 * строками вида «12.3%», и их можно читать по мере поступления. execFile
 * отдаёт вывод только в конце, поэтому здесь spawn.
 */
async function download(url: string, destination: string, onProgress?: ProgressFn): Promise<void> {
  const args = [
    '-L', '-m', '600', '--fail',
    // «#» — короткая строка прогресса: одна на всё скачивание, без полосок
    '--progress-bar', '-o', destination, url
  ]
  const { spawn } = require('node:child_process') as typeof import('node:child_process')

  await new Promise<void>((resolve, reject) => {
    const child = spawn('curl.exe', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let tail = ''
    let reported = 0

    child.stderr.on('data', (chunk: Buffer) => {
      tail += chunk.toString('utf8')
      // держим только хвост: строка прогресса перезаписывается через \r
      tail = tail.slice(-400)
      const match = tail.match(/(\d+(?:\.\d+)?)\s*%/)
      if (!match) return
      const percent = Math.min(100, Math.round(Number(match[1])))
      // сообщаем только о целом новом проценте: иначе событий будет тысяча
      if (percent <= reported) return
      reported = percent
      onProgress?.(percent, 'download', `скачивание ${percent}%`)
    })

    child.on('error', reject)
    child.on('close', (code: number) => {
      if (code === 0) {
        onProgress?.(100, 'download', 'скачивание завершено')
        resolve()
      } else {
        reject(new Error(`curl завершился с кодом ${code}`))
      }
    })
  })
}

/** Переносит текущую папку компонента в backups/, чтобы можно было откатиться. */
/** Сообщает интерфейсу, где обновление и сколько сделано. */
function report(target: UpdateProgress['target'], percent: number, stage: UpdateProgress['stage'], message: string): void {
  emit('update:progress', { target, percent, stage, message })
}

function backup(dir: string): void {
  try {
    if (!fs.existsSync(dir)) return
    fs.mkdirSync(BACKUPS_DIR, { recursive: true })
    const target = path.join(BACKUPS_DIR, `${path.basename(dir)}-${Date.now()}`)
    fs.renameSync(dir, target)
  } catch (error) {
    logger.write(`[updater] не удалось сделать резервную копию ${dir}: ${String(error)}`)
  }
}

/**
 * Ставит обновление компонента.
 *
 * Компоненты распространяются архивами: скачиваем архив, переносим старую
 * папку в резервную копию, распаковываем новую и возвращаем списки
 * пользователя на место — обновление не должно задевать то, что человек
 * дописал руками.
 */
export async function applyComponentUpdate(
  key: ComponentKey,
  zapret: ZapretComponent,
  tgws: TgWsComponent
): Promise<{ ok: boolean; message: string }> {
  report(key, 0, 'download', 'ищу релиз')
  const release = await latestRelease(REPOS[key])
  if (!release) {
    report(key, 0, 'error', 'не удалось получить список файлов релиза')
    return { ok: false, message: 'не удалось получить список файлов релиза' }
  }
  return installComponentRelease(key, release, zapret, tgws)
}

/**
 * Ставит конкретную версию, которую человек выбрал сам: откат после плохого
 * релиза или переход на новую мажорную раньше, чем её отметили «последней».
 * Путь установки общий с обновлением — только релиз ищем по тегу.
 */
export async function installComponentVersion(
  key: ComponentKey,
  tag: string,
  zapret: ZapretComponent,
  tgws: TgWsComponent
): Promise<{ ok: boolean; message: string }> {
  report(key, 0, 'download', `ищу релиз ${tag}`)
  const release = await releaseByTag(REPOS[key], tag)
  if (!release) {
    report(key, 0, 'error', `релиз ${tag} не найден`)
    return { ok: false, message: `релиз ${tag} не найден` }
  }
  return installComponentRelease(key, release, zapret, tgws)
}

/** Общий путь «обновить» и «поставить выбранную версию»: стоп, загрузка, подмена. */
async function installComponentRelease(
  key: ComponentKey,
  release: GitHubRelease,
  zapret: ZapretComponent,
  tgws: TgWsComponent
): Promise<{ ok: boolean; message: string }> {
  const component = key === 'zapret' ? zapret : tgws
  // Обновляем туда, где пакет действительно лежит: иначе для пакета в папке
  // с другим именем свежая версия легла бы рядом, а программа продолжала бы
  // читать прежнюю — и показывала старую версию как установленную.
  const dir = key === 'zapret' ? zapret.dir : tgws.dir
  const say = (percent: number, stage: UpdateProgress['stage'], message: string) =>
    report(key, percent, stage, message)

  if (component.isRunning()) {
    const stopped = await component.stop()
    if (!stopped.ok) return { ok: false, message: 'не удалось остановить компонент' }
  }

  say(2, 'download', release.tag_name)

  // архив обновления: zip для zapret; у tg-ws-proxy архива нет вовсе
  const files = assets(release)
  const archiveAsset =
    files.find((asset) => /\.zip$/i.test(asset.name)) ??
    files.find((asset) => /\.(zip|7z|rar)$/i.test(asset.name))

  // ...но релиз tg-ws-proxy архива не содержит вовсе: там лежит один файл
  // TgWsProxy_windows.exe (рядом сборки для Linux, macOS и Windows 7 — их не
  // трогаем). Распаковывать нечего — кладём exe на место как есть. Раньше
  // такое обновление падало с «в релизе нет архива».
  const exeAsset =
    archiveAsset === undefined && key === 'tgws'
      ? files.find((asset) => asset.name === EXE_NAME) ?? files.find((asset) => /\.exe$/i.test(asset.name))
      : undefined
  const tmpRoot = tmpDir()
  const source = archiveAsset ?? exeAsset
  if (!source) {
    say(0, 'error', 'в релизе нет архива')
    return { ok: false, message: 'в релизе нет архива — откройте страницу релиза' }
  }
  const archive = path.join(tmpRoot, source.name)
  try {
    fs.mkdirSync(tmpRoot, { recursive: true })
    await download(source.browser_download_url, archive, (percent, stage, message) =>
      say(percent, stage, message)
    )

    // Списки адресов: сохраняем ВСЕ, какие есть, и возвращаем на место.
    //
    // Обновление zapret приносит свои versions списков — list-general.txt,
    // list-google.txt и остальные. Человек их правит руками (и через наш
    // редактор), и если после обновления его правки затираются свежими, вся
    // настройка уезжает: домены, которые он дописал, исчезают, а те, что он
    // убрал, возвращаются. Поэтому возвращаем человеку именно его файлы, а
    // новые списки релиза кладём рядом с ними.
    const savedLists = new Map<string, string>()
    // Своя стратегия тоже человекова собственность: обновление приносит
    // стандартные батники релиза, но custom.bat в нём никогда не лежит, и
    // после замены папки файл просто пропадал вместе со всем, что человек в
    // него написал, — а выбранная стратегия указывала на несуществующее.
    let savedCustom: string | null = null
    if (key === 'zapret') {
      for (const name of zapret.listFiles()) {
        try {
          savedLists.set(name, zapret.readUserList(name))
        } catch {
          /* нечитаемый список не помеха */
        }
      }
      try {
        savedCustom = zapret.readCustomBat()
      } catch {
        savedCustom = null
      }
    }

    backup(dir)
    fs.mkdirSync(dir, { recursive: true })

    if (exeAsset) {
      // exe не распаковывается: только переносим и даём ему то имя, под
      // которым компонент его ищет — иначе файл из GitHub с другим именем
      // лег бы в папку мёртвым грузом.
      fs.copyFileSync(archive, path.join(dir, EXE_NAME))
      // версия exe нигде не написана, поэтому запоминаем её сами — иначе
      // после обновления плашка продолжала бы предлагать то, что уже стоит
      tgws.recordVersion(release.tag_name.replace(/^v/, ''))
      fs.rmSync(archive, { force: true })
      logger.write(`[updater] ${key} обновлён до ${release.tag_name}`)
      say(100, 'done', `готово: ${release.tag_name}`)
      return { ok: true, message: `обновлено до ${release.tag_name}` }
    }

    say(100, 'unpack', 'распаковываю')
    const extractDir = path.join(tmpRoot, `extract-${key}-${Date.now()}`)
    fs.mkdirSync(extractDir, { recursive: true })
    await extract(archive, extractDir)

    // внутри архива может быть как сама папка, так и её содержимое
    const entries = fs.readdirSync(extractDir)
    const nested = entries.length === 1 ? path.join(extractDir, entries[0]) : extractDir
    copyRecursive(nested, dir)

    if (key === 'zapret') {
      // Списки по умолчанию — только для тех, которых у человека нет вовсе.
      zapret.ensureUserLists()
      for (const [name, text] of savedLists) {
        try {
          zapret.writeUserList(name, text)
        } catch {
          /* не записалось — человек увидит список по умолчанию */
        }
      }
      logger.write(`[updater] списки zapret возвращены на место: ${savedLists.size} файлов`)
      if (savedCustom !== null) {
        try {
          zapret.writeCustomBat(savedCustom)
          logger.write('[updater] custom.bat возвращён на место')
        } catch {
          /* не записалось — файл соберётся по шаблону при первой правке */
        }
      }
    }

    fs.rmSync(archive, { force: true })
    fs.rmSync(extractDir, { recursive: true, force: true })
    logger.write(`[updater] ${key} обновлён до ${release.tag_name}`)
    say(100, 'done', `готово: ${release.tag_name}`)
    return { ok: true, message: `обновлено до ${release.tag_name}` }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.write(`[updater] обновление ${key} не удалось: ${message}`)
    say(0, 'error', message)
    return { ok: false, message }
  }
}

/** Распаковка архива: Expand-Archive для zip, 7z, если он есть. */
async function extract(archive: string, destination: string): Promise<void> {
  const { execFile } = require('node:child_process') as typeof import('node:child_process')
  const { promisify } = require('node:util') as typeof import('node:util')
  const run = promisify(execFile)
  if (/\.zip$/i.test(archive)) {
    const script = `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destination.replace(/'/g, "''")}' -Force`
    await run('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 300000 })
    return
  }
  await run('7z', ['x', `-o${destination}`, archive, '-y'], { windowsHide: true, timeout: 300000 })
}

function copyRecursive(source: string, destination: string): void {
  fs.mkdirSync(destination, { recursive: true })
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name)
    const to = path.join(destination, entry.name)
    if (entry.isDirectory()) copyRecursive(from, to)
    else fs.copyFileSync(from, to)
  }
}

/** Что сторожу нужно знать, чтобы поднять программу после установки. */
export interface RelaunchGuardOptions {
  /** Номер процесса установщика: по нему и ждём конца установки. */
  installerPid: number
  /** Имя образа установщика без .exe — на случай, если он перезапустился. */
  installerName: string
  /** Полный путь к exe программы. */
  appPath: string
  /** Имя образа программы без .exe: по нему проверяем, поднялась ли она. */
  appName: string
  /** Версия, с которой обновлялись: её покажет окно перехода. */
  fromVersion: string
  /**
   * Это переустановка той же версии, а не обновление.
   *
   * В окне перехода тогда нет стрелки «было → стало»: версия одна и та же.
   */
  reinstall?: boolean
  /** Сколько ждать установщик, секунд. */
  timeoutSeconds?: number
}

/** Кавычки внутри одинарных строк PowerShell удваиваются. */
const psString = (text: string): string => `'${text.replace(/'/g, "''")}'`

/**
 * Сценарий сторожа: дождаться конца установки и поднять программу.
 *
 * Раньше это был командный файл, который искал установщик по имени в выводе
 * `tasklist` — и потому висел на экране, а иногда не закрывался вовсе: имя
 * образа в выводе `tasklist` обрезается, сторож не находил того, что искал, и
 * крутил ожидание без конца. Теперь сценарий ждёт не имя, а номер процесса —
 * тот самый, под которым мы установщик и запустили, — да и выполняется он
 * скрытым PowerShell, поэтому никакого окна на экране нет.
 *
 * Ключа «--force-run» мало: установщики прежних сборок его не знают и молча
 * пропускают, а тихая установка сама программу не запускает. Сторож живёт
 * отдельным процессом: наша программа к моменту конца установки уже закрыта.
 */
export function relaunchGuardScript(options: RelaunchGuardOptions): string {
  const seconds = Math.min(3600, Math.max(60, Math.trunc(options.timeoutSeconds ?? 900)))
  const args = relaunchArgs(options.fromVersion, options.reinstall === true)
    .map((arg) => psString(arg))
    .join(',')
  const start = `Start-Process -FilePath ${psString(options.appPath)} -ArgumentList @(${args})`
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    `$installer=${Math.trunc(options.installerPid)}`,
    `$setup=${psString(options.installerName)}`,
    `$name=${psString(options.appName)}`,
    `$deadline=(Get-Date).AddSeconds(${seconds})`,
    // Ждём именно номер процесса. Имя — только подстраховка: если установщик
    // перезапустился с повышением прав, его номер сменился, а имя то же.
    'while((Get-Date) -lt $deadline){',
    '  if(-not (Get-Process -Id $installer -ErrorAction SilentlyContinue)){',
    '    if(-not (Get-Process -Name $setup -ErrorAction SilentlyContinue)){ break }',
    '  }',
    '  Start-Sleep -Milliseconds 500',
    '}',
    // Установщик закончил, но программу он мог ещё не открыть: даём полторы
    // секунды, иначе поднимем второй экземпляр рядом с его собственным.
    'Start-Sleep -Milliseconds 1500',
    'if(-not (Get-Process -Name $name -ErrorAction SilentlyContinue)){',
    `  ${start}`,
    '}',
    // Сценарий одноразовый: стираем себя, чтобы в temp не копились файлы.
    'try{ Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue }catch{}',
    'exit'
  ].join('\n')
}

/**
 * Поднимает сторожа обновления.
 *
 * Окно ему не нужно вовсе: запускаем скрытым PowerShell — тем же способом,
 * каким поднимаем дозорного компонентов. Командная строка здесь не годится:
 * отдельный процесс cmd.exe получает собственное окно, и спрятать его из
 * программы нельзя.
 */
export function spawnRelaunchGuard(options: RelaunchGuardOptions): void {
  if (process.platform !== 'win32') return
  try {
    const file = path.join(os.tmpdir(), `ZapretHub.Relaunch.${process.pid}.ps1`)
    // BOM: PowerShell 5.1 без метки читает файл в системной кодировке.
    fs.writeFileSync(file, `\ufeff${relaunchGuardScript(options)}`, 'utf8')
    const { spawn } = require('node:child_process') as typeof import('node:child_process')
    spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', file],
      { detached: true, stdio: 'ignore', windowsHide: true }
    ).unref()
    logger.write(`[hub] после обновления программу поднимет: ${file}`)
  } catch (error) {
    // Сторож — страховка, не основа: без него установщик поднимет программу сам
    logger.write('[hub] сторож перезапуска не записался: ' + String(error))
  }
}

/**
 * Переустановка программы.
 *
 * Нужна, когда программа сломана или поставлена криво: переустановка кладёт
 * файлы заново, а настройки и компоненты трогать не обязана — установщик
 * пишет поверх существующего.
 *
 * Заодно решает и вторую задачу: если на GitHub к этому моменту вышла новая
 * версия, человеку незачем ставить старую — ему предлагают обновление, а не
 * молча переустанавливают то же самое.
 */
export type ReinstallKind = 'reinstall' | 'update'

export interface ReinstallResult {
  ok: boolean
  message: string
  /** Чем кончилось: поставили заново или нашли обновление. */
  kind: ReinstallKind
  /** Что известно об обновлении, когда оно нашлось. */
  info: AppUpdateInfo | null
}

/**
 * Что делать: ставить заново или предлагать обновление.
 *
 * Отдельная функция, а не ветка внутри переустановки: решение чистое, и по
 * нему стенд проверяет выбор, не обращаясь к GitHub.
 */
export function reinstallKind(latest: string, current: string): ReinstallKind {
  const next = String(latest ?? '').replace(/^v/, '').trim()
  const now = String(current ?? '').trim()
  if (!next || !now) return 'reinstall'
  return compareVersions(next, now) > 0 ? 'update' : 'reinstall'
}

/**
 * Переустановка программы: той же версии, либо предложение обновиться.
 *
 * Программа закрывается сама — так же, как при обновлении: exe занят, пока
 * программа работает, поэтому ставит всегда установщик. Поднимает программу
 * сторож, он же передаёт ей версию, с которой её ставили.
 */
export async function reinstallApp(): Promise<ReinstallResult> {
  if (programUpdating) {
    return { ok: true, message: 'установка уже идёт', kind: 'reinstall', info: null }
  }
  const current = app.getVersion()
  const release = await latestRelease(APP_REPO)
  if (!release) {
    return { ok: false, message: 'не удалось спросить GitHub', kind: 'reinstall', info: null }
  }
  const latest = (release.tag_name ?? '').replace(/^v/, '')
  const kind = reinstallKind(latest, current)
  if (kind === 'update') {
    return {
      ok: true,
      message: `на GitHub есть ${latest}, стоит ${current}`,
      kind,
      info: {
        current,
        latest,
        url: release.html_url,
        notes: (release.body ?? '').slice(0, 4000),
        publishedAt: release.published_at ?? ''
      }
    }
  }
  const files = assets(release)
  const installer = files.find((asset) => /\.exe$/i.test(asset.name))
  if (!installer) {
    return {
      ok: false,
      message: 'в релизе нет установщика',
      kind: 'reinstall',
      info: null
    }
  }
  try {
    await download(installer.browser_download_url, path.join(os.tmpdir(), installer.name), (percent, stage, message) =>
      report('app', percent, stage, message)
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message, kind: 'reinstall', info: null }
  }
  runInstaller(path.join(os.tmpdir(), installer.name), current, true)
  return {
    ok: true,
    message: 'программа закроется, переустановится и поднимется сама',
    kind: 'reinstall',
    info: null
  }
}

/**
 * Установщик программы уже запущен.
 *
 * Пока он работает, старая программа ещё жива: установщик гасит её не сразу.
 * В эти секунды кнопку обновления в свёрнутом окне можно нажать второй раз,
 * и поверх первой установки пойдёт вторая. Раньше это было видно как
 * непонятная ошибка установки — теперь повторный запуск просто не начинается.
 */
let programUpdating = false

/** Можно ли ещё раз запустить установку программы. */
export function programUpdateRunning(): boolean {
  return programUpdating
}

/**
 * Ставит скачанный установщик тихо и ставит сторожа.
 *
 * @param reinstall это переустановка той же версии, а не обновление: тогда
 *   окно перехода показывает версию без стрелки.
 */
/**
 * Пуск установщика: наружу, чтобы стенд мог проверить весь путь, а не только
 * отдельные его куски.
 */
export function runInstaller(target: string, fromVersion: string, reinstall: boolean): void {
  const { spawn } = require('node:child_process') as typeof import('node:child_process')
  // Метку кладём заранее: после установки этой программы уже не будет, а
  // установщику про прежнюю версию ничего не известно. По метке окно перехода
  // покажет и та программа, которую поднял сам установщик, — сторож в этом
  // случае её не трогает и ключа она не получает.
  writeUpdateFlag(fromVersion, reinstall)
  const setup = spawn(target, ['/S', '--force-run'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  })
  setup.unref()
  // Сторожа ставим по номеру запущенного установщика: ждать по имени он
  // будет вечно, если имя в выводе tasklist окажется обрезанным.
  if (!setup.pid) return
  // Считаем установку начавшейся только теперь: не запустился установщик —
  // значит, программа не обновляется и кнопку гасить незачем.
  programUpdating = true
  spawnRelaunchGuard({
    installerPid: setup.pid,
    installerName: path.basename(target).replace(/\.exe$/i, ''),
    appPath: app.getPath('exe'),
    appName: path.basename(app.getPath('exe')).replace(/\.exe$/i, ''),
    fromVersion,
    reinstall
  })
}

/**
 * Обновление самой программы.
 *
 * exe занят, пока программа работает, поэтому скачиваем установщик,
 * останавливаем компоненты и запускаем его: установщик сам закроет нас и
 * поставит новую версию.
 */
export async function applyAppUpdate(): Promise<{ ok: boolean; message: string }> {
  if (programUpdating) return { ok: true, message: 'установка уже идёт' }
  const release = await latestRelease(APP_REPO)
  if (!release) return { ok: false, message: 'не удалось получить релиз' }
  const files = assets(release)
  const installer = files.find((asset) => /\.exe$/i.test(asset.name))
  if (!installer) {
    await shell.openExternal(release.html_url)
    return { ok: true, message: 'открыта страница релиза' }
  }
  const target = path.join(os.tmpdir(), installer.name)
  const say = (percent: number, stage: UpdateProgress['stage'], message: string) =>
    report('app', percent, stage, message)
  try {
    say(0, 'download', 'ищу установщик')
    await download(installer.browser_download_url, target, (percent, stage, message) =>
      say(percent, stage, message)
    )
    // Ключ тишины — «/S». Установщик собирает NSIS, а не Inno Setup, и ключи
    // Inno (/VERYSILENT, /SUPPRESSMSGSBOXES, /NORESTART) он не понимает: раньше
    // здесь стояли они, и вместо тихой установки человеку открывался мастер
    // установки с кнопками «Далее», хотя программа обещает «закроется и
    // запустит его». NSIS неизвестные ключи просто игнорирует, поэтому
    // молчание выглядело работающим, а на деле было нет.
    //
    // «--force-run» — просьба поднять программу после тихой установки: без
    // неё NSIS считает, что тихая установка ничего не запускает, и человек
    // остаётся перед пустым рабочим столом. Сторож ниже — на тот случай,
    // если установщик этой просьбы не знает: он поднимет программу сам и
    // передаст ей версию, с которой её обновляли.
    runInstaller(target, app.getVersion(), false)
    say(100, 'done', 'установщик запущен')
    return { ok: true, message: 'установщик запущен, программа закроется и поднимется сама' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    say(0, 'error', message)
    return { ok: false, message }
  }
}
