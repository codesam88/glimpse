// License hygiene gate — single source of truth for CI
// (.github/workflows/ci.yml) and `just licenses`. Fails on
// unknown/unidentified licenses; permissive + weak-copyleft pass.
// Run from anywhere: it resolves the repo root itself.
import { execSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const raw = execSync('npx --prefix web license-checker --production --json', {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
})
const licenses = JSON.parse(raw)
const allow =
  /^(MIT|ISC|BSD-[23]-Clause|Apache-2\.0|0BSD|CC0-1\.0|Unlicense|MPL-2\.0|CC-BY-[0-9.]+|CC-BY-SA-[0-9.]+|Python-2\.0|PSF-2\.0|BlueOak-1\.0\.0|WTFPL|UNLICENSED|\(?MPL-2\.0 OR Apache-2\.0\)?|\(?EPL-2\.0 OR GPL-3\.0-or-later\)?|\(MIT OR [^)]+\))/i
const bad = Object.entries(licenses).filter(
  ([, v]) => !allow.test(v.licenses || ''),
)
for (const [k, v] of bad) console.log('NON-ALLOWED:', k, '=>', v.licenses)
if (bad.length) {
  console.error('Unknown/non-allowed licenses found')
  process.exit(1)
}
console.log('License check passed.')
