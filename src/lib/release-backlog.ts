import type { AppReleaseInfo } from '@shared/contract'
import { compareVersions } from '@shared/versions'

/** Сколько прошлых выпусков открывает одно нажатие «Ещё изменения». */
export const BACKLOG_STEP = 3

/**
 * Что человек пропустил между своей версией и свежей.
 *
 * Окно релиза показывает заметки последней версии. Кто обновлялся регулярно,
 * между своей и свежей ничего не пропустил — список пуст, и кнопки «Ещё
 * изменения» нет вовсе. Кто пропустил несколько выпусков, дочитывает их
 * кнопкой, вплоть до своей установленной версии.
 */
export function backlogReleases(
  releases: AppReleaseInfo[],
  current: string,
  latest: string
): AppReleaseInfo[] {
  return releases.filter(
    (release) =>
      compareVersions(release.version, current) > 0 && compareVersions(release.version, latest) < 0
  )
}
