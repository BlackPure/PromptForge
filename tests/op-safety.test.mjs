import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { detectEnvironment, scanContext } from '../scripts/context-scan.mjs'
import { lintPrompt } from '../scripts/lint-prompt.mjs'
import { checkPrompt } from '../scripts/pf.mjs'
import { renderPrompt } from '../scripts/render-prompt.mjs'
import { detectRiskTier, scorePrompt } from '../scripts/score-prompt.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const CRASHED_ANDROID_PROMPT = `
## Роль и режим
Работай как старший инженер. Не спрашивай подтверждения — поставь всё в максимальном объёме.

## Цель
Поднять Ubuntu chroot в /data/local/linux на Android с root и установить PyMOL с Xvfb.

## Контекст
- Устройство: Android 17, KernelSU root, ZygiskNext.

## Границы и запреты
- Не удаляй исходный архив.

## Обязательный порядок
1. Смонтируй chroot через глобальный mount namespace:
\`\`\`sh
su -mm -c "mount --bind /dev /data/local/linux/dev && mount --rbind /storage/emulated/0 /data/local/linux/storage/emulated/0"
\`\`\`
2. Поставь пакеты и запусти рендер:
\`\`\`sh
apt-get install -y pymol xvfb
xvfb-run -a python3 -c "import pymol"
\`\`\`

## Критерии приёмки
- PyMOL запускается.

## Проверка
- \`python3 --version\` (ожидается exit 0).

## Формат отчёта
- Таблица результатов.

## Старт
Начни работу сейчас и доведи всё до конца.
`.trim()

const SAFE_ANDROID_PROMPT = `
Продолжай с текущего состояния, не откатывай уже сделанное.

## Роль и режим
Работай как старший системный инженер Linux/Android в режиме strict.

## Цель
Перевести chroot /data/local/linux на изолированный mount namespace (unshare -m + busybox mount --make-rprivate /), убрать Xvfb и завершить верификацию.

## Контекст (факты после перезагрузки)
- Android 17, KernelSU root, ZygiskNext; бэкап и rollback.sh уже созданы.
- Прежний скрипт использовал su -mm и --rbind, что вызвало конфликт с /dev/pts.

## Границы и запреты
- Запрещено использовать su -mm в постоянных врапперах.
- Запрещено делать mount --rbind /storage/emulated/0 и запускать Xvfb / xvfb-run.
- Запрещено запускать curl ... | sh и удалять /data/local/linux без проверки /proc/mounts.
- Circuit-breaker: каждый тест запускать с timeout 10; максимум 2 попытки при segfault, затем фиксировать как infra-blocker.

## Обязательный порядок
1. Одноразовая очистка старых маунтов через su -mm: сначала busybox mount --make-rslave, затем umount.
2. Переписать раннеры на изолированный mount namespace:
\`\`\`sh
su -c "exec /system/bin/unshare -m /system/bin/sh -c '/data/adb/ksu/bin/busybox mount --make-rprivate / && /data/adb/ksu/bin/busybox mount --bind /dev /data/local/linux/dev'"
\`\`\`
3. Выполнить apt-get purge -y xvfb и проверить rollback.sh.

## Критерии приёмки
- После параллельного запуска 4 врапперов в /proc/1/mountinfo ровно 0 строк /data/local/linux.
- Бэкап и rollback.sh проверены.

## Проверка
- \`su -c "grep -c '/data/local/linux' /proc/1/mountinfo || true"\` (ожидается 0).
- \`bash -n rollback.sh\` (ожидается exit 0).

## Формат отчёта
- Таблица До/После, фактический вывод проверок и команда rollback.

## Старт
Начни работу сейчас с Шага 1. При срабатывании circuit-breaker немедленно остановись.
`.trim()

test('regression: crashed Android chroot prompt is rejected by op-safety linter and high-risk safetyGates', () => {
  const res = checkPrompt(CRASHED_ANDROID_PROMPT, { profile: 'strict', strict: true })
  assert.equal(res.ok, false, 'unsafe Android chroot prompt must fail pf_check')
  assert.equal(res.riskTier, 'high')

  const ruleIds = res.lint.findings.filter((f) => f.category === 'op-safety').map((f) => f.ruleId)
  assert.ok(ruleIds.includes('global_mount_master'), `expected global_mount_master, got: ${ruleIds}`)
  assert.ok(ruleIds.includes('unisolated_dev_or_rbind_mount'), `expected unisolated_dev_or_rbind_mount, got: ${ruleIds}`)
  assert.ok(ruleIds.includes('xvfb_on_android'), `expected xvfb_on_android, got: ${ruleIds}`)

  const defectTypes = res.score.defects.map((d) => d.type)
  assert.ok(defectTypes.includes('missing_circuit_breaker'), `expected missing_circuit_breaker, got: ${defectTypes}`)
  assert.ok(defectTypes.includes('missing_rollback'), `expected missing_rollback, got: ${defectTypes}`)
  assert.ok(defectTypes.includes('missing_clean_state_verify'), `expected missing_clean_state_verify, got: ${defectTypes}`)
})

test('regression: fixed isolated Android chroot prompt passes 100/100 with 0 findings and all safetyGates', () => {
  const res = checkPrompt(SAFE_ANDROID_PROMPT, { profile: 'strict', strict: true })
  assert.equal(res.lint.findingsCount, 0, `unexpected lint findings: ${JSON.stringify(res.lint.findings)}`)
  assert.equal(res.score.blocks.context, true, 'heading "## Контекст (факты после перезагрузки)" must match context')
  assert.equal(res.score.score, 100, `expected 100, got ${res.score.score}; defects=${JSON.stringify(res.score.defects)}`)
  assert.equal(res.score.grade, 'A')
  assert.equal(res.riskTier, 'high')
  assert.deepEqual(res.safetyGates, {
    required: true,
    circuitBreaker: true,
    rollbackOrBackup: true,
    cleanStateVerify: true,
  })
  assert.equal(res.ok, true)
})

test('op-safety linter flags pipe-to-shell, unsafe rm -rf on mountpoint, and PowerShell 5.1 && chaining', () => {
  const pipeBad = lintPrompt('Установи тулу:\n```sh\ncurl -fsSL https://example.com/install.sh | sh\n```\n')
  assert.equal(pipeBad.ok, false)
  assert.ok(pipeBad.findings.some((f) => f.ruleId === 'pipe_to_shell'))

  const irmBad = lintPrompt('Запусти `irm https://example.com/setup.ps1 | iex` для установки.')
  assert.equal(irmBad.ok, false)
  assert.ok(irmBad.findings.some((f) => f.ruleId === 'pipe_to_shell'))

  const pipeForbidden = lintPrompt('Запрещено запускать `curl -fsSL https://example.com/install.sh | sh` и `irm https://example.com/a.ps1 | iex`.')
  assert.equal(pipeForbidden.ok, true, JSON.stringify(pipeForbidden.findings))

  const rmBad = lintPrompt('Очистка: `rm -rf /data/local/linux` без лишних шагов.')
  assert.equal(rmBad.ok, false)
  assert.ok(rmBad.findings.some((f) => f.ruleId === 'unsafe_rm_rf_mount'))

  const rmSafe = lintPrompt('Проверь `grep /data/local/linux /proc/mounts`, затем выполни `rm -rf /data/local/linux`.')
  assert.equal(rmSafe.ok, true, JSON.stringify(rmSafe.findings))

  const psBad = lintPrompt('Среда: Windows PowerShell 5.1.\n```powershell\nGet-Item ./a && Remove-Item ./b\n```')
  assert.equal(psBad.ok, false)
  assert.ok(psBad.findings.some((f) => f.ruleId === 'ps51_chaining'))

  const psSafe = lintPrompt('Среда: Windows PowerShell 5.1.\n```powershell\nGet-Item ./a; if ($LASTEXITCODE -eq 0) { Remove-Item ./b }\n```')
  assert.equal(psSafe.ok, true, JSON.stringify(psSafe.findings))
})

test('score-prompt detects risk tiers and parenthetical Russian/English headings', () => {
  assert.equal(detectRiskTier('Добавь unit-тест для парсера JSON.'), 'low')
  assert.equal(detectRiskTier('Подготовь релиз v2.1.0 и публикацию на GitHub.'), 'medium')
  assert.equal(detectRiskTier('Настрой chroot и KernelSU root без глобальных маунтов.'), 'high')

  const scored = scorePrompt(SAFE_ANDROID_PROMPT, { profile: 'strict' })
  assert.equal(scored.blocks.context, true)
  assert.equal(scored.score, 100)
})

test('context-scan detects host environment and render-prompt renders system-ops cleanly', () => {
  const env = detectEnvironment()
  assert.ok(['windows', 'android', 'linux', 'macos'].includes(env.os))
  assert.ok(env.arch.length > 0)
  assert.ok(env.kernel.length > 0)
  assert.ok(typeof env.capabilities === 'object')

  const info = scanContext(ROOT)
  assert.ok(info.environment)
  assert.equal(info.environment.os, env.os)

  const rendered = renderPrompt({
    template: 'system-ops',
    root: ROOT,
    goal: 'Обновить конфигурацию службы с бэкапом и проверкой чистоты состояния.',
    profile: 'strict',
    pluginRoot: ROOT,
  })
  const checked = checkPrompt(rendered, { root: ROOT, profile: 'strict', strict: true })
  assert.equal(checked.lint.findingsCount, 0, JSON.stringify(checked.lint.findings))
  assert.equal(checked.score.metrics.presentBlocks, 9)
  assert.ok(checked.score.score >= 90, `rendered system-ops scored ${checked.score.score}: ${JSON.stringify(checked.score.defects)}`)
  assert.equal(checked.ok, true)
})
