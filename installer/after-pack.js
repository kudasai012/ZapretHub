/**
 * После сборки: выкидываем чужие языки Chromium.
 *
 * Программа говорит на двух языках, а папка locales весит десятки мегабайт —
 * человеку они не нужны. Сам файл лежит в installer/ и едет в сборку
 * (см. afterPack в electron-builder.yml).
 */
const fs = require('node:fs')
const path = require('node:path')

const KEEP = new Set(['en-US.pak', 'ru.pak'])

exports.default = async function afterPack(context) {
  const locales = path.join(context.appOutDir, 'locales')
  if (!fs.existsSync(locales)) return
  for (const file of fs.readdirSync(locales)) {
    if (!KEEP.has(file)) fs.rmSync(path.join(locales, file), { force: true })
  }
}
