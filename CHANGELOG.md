# Changelog

All notable changes to PromptForge are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-30

### Added
- Справочник платформенных инвариантов `references/env-guardrails.json` (`android_root`, `windows_ps51`, `linux_privileged`) и авто-детект среды исполнения `detectEnvironment()` в `scripts/context-scan.mjs` (`pf_scan`).
- Детектор операционной безопасности `OP_SAFETY_RULES` в `scripts/lint-prompt.mjs` (проверка сырого текста, включая код-блоки, на `su -mm`, неизолированный `mount --bind /dev` / `--rbind`, `Xvfb` на Android, `curl|sh` / `irm|iex`, незащищённый `rm -rf` по mountpoint, сырой `dd of=/dev/block/...` и `&&`/`||` в Windows PowerShell 5.1, с защитой от ложных срабатываний на явные запреты и проверки).
- Авто-классификатор риска (`riskTier: low|medium|high`) и обязательные `safetyGates` (`circuitBreaker`, `rollbackOrBackup`, `cleanStateVerify`) для `high-risk` системных промптов в `scripts/score-prompt.mjs` и `scripts/pf.mjs`.
- Новый шаблон `templates/system-ops.md` (`Baseline + Rollback → Read-only Preflight → Isolated Canary → Rollout → Clean-State Verify`) — всего 12 шаблонов.
- Регрессионный тест-сьют `tests/op-safety.test.mjs` (включая регрессию аварийного и исправленного Android chroot промптов).

### Changed
- `skills/promptforge/SKILL.md`, `rules/AGENTS.md` и `references/prompt-forge.md` дополнены пунктом меню `system-ops`, правилом read-only preflight флагов хоста и разделением `Safe Core` vs `Experimental` в вариантах A/B/C.
- `scripts/render-prompt.mjs` автоматически подставляет блок среды исполнения и платформенные `mandatoryBoundaries` для `system-ops` и `strict`.
- `scripts/package.mjs` и `scripts/validate.mjs` включают и проверяют `references/env-guardrails.json` и `templates/system-ops.md`.

### Fixed
- В `scripts/score-prompt.mjs` исправлены регулярные выражения заголовков (`## Контекст (...)` и аналоги с уточнением в скобках теперь корректно распознаются).
- В `tests/package-and-validate.test.mjs` распаковка ZIP при тестировании стала кросс-платформенной (Windows `Expand-Archive` / POSIX `unzip`).

## [2.0.0] - 2026-12-26

### Added
- Единый zero-dependency CLI `scripts/pf.mjs` с подкомандами `scan`, `templates`, `render`, `check` (lint + score + fact-grounding по реальным скриптам и путям проекта) и `guard`.
- Детерминированный рендерер шаблонов `scripts/render-prompt.mjs` с гидрацией фактов из `context-scan` и профилями плотности `compact`, `standard`, `strict`.
- Нативный stdio JSON-RPC 2.0 MCP-сервер `scripts/mcp-server.mjs` и `mcp_config.json` (инструменты `pf_scan`, `pf_check`, `pf_render`, `pf_templates`).
- Опциональный read-only guardrail `hooks.json` и `scripts/readonly-guard-hook.mjs` для физического ограничения пишущих вызовов в активной сессии `/promptforge`.
- 3 новых шаблона 9/9 (`templates/subagent-or-plan.md`, `templates/ui-frontend.md`, `templates/perf-optimize.md`) — всего 11 шаблонов.
- Приоритетная интеграция `ask_question` в `skills/promptforge/SKILL.md` и обновлённая матрица выбора шаблонов в `references/prompt-forge.md`.
- Восстановлены `package.json`, детерминированный упаковщик `scripts/package.mjs` (POSIX-пути `/` + `dist/SHA256SUMS.txt`) и `.github/workflows/ci.yml`.
- Второй качественный гейт `scripts/promptforge_gate_v2.mjs` (без изменения `scripts/promptforge_gate.mjs`).

### Changed
- `scripts/score-prompt.mjs` переведён на EN+RU, проверяет непустоту каждого из 9 блоков (без подмены `КОНТЕКСТ` строкой `Артефакт:`), конкретность блока `ПРОВЕРКА`, бюджет длины и игнорирует URL query-параметры, HTML/XML-теги и generics.
- `scripts/lint-prompt.mjs` получил детектор утечек секретов/токенов (включая блоки кода), `--json` и `--autofix`.
- `scripts/context-scan.mjs` теперь читает git-теги (топ-5), `run:` команды из `.github/workflows/*.yml`, проектные инструкции, монорепы, стеки CMake/Android, кандидаты `lint`/`typecheck` и `.promptforge.json`.
- `scripts/validate.mjs` теперь обязательно проверяет `scripts/score-prompt.mjs`, `mcp_config.json`, `hooks.json` и все продуктовые `scripts/*.mjs`.

### Fixed
- Исправлена группировка скобок в `scripts/context-scan.mjs` при фильтрации файлов-артефактов (каталог `checksums` больше не попадает в `artifacts`).
- Убран хардкод путей PromptForge из `importantFiles` в `scripts/context-scan.mjs`.
- В `scripts/readonly-guard-hook.mjs` используется Unicode-совместимая граница для кириллических команд выхода (`выполняй`, `выход`, `стоп`, `хватит`).

## [1.7.0] - 2026-12-24

### Added
- Интерактивный режим `/promptforge` (также `/prompt-forge`, `@promptforge`, `promptforge:`) с коротким меню, вариантами A/B/C, режимом `решай сам`, лимитом в два раунда уточнений и явными командами выхода.
- Одношаговый режим одной фразы и режим продолжения диалога (`next-step`).
- Универсальный read-only сканер проекта `scripts/context-scan.mjs` (Node.js, Python, Rust, Go, .NET, JVM, Make, Docker и Antigravity Plugin через `plugin.json`).
- 7 готовых шаблонов в `templates/`: `audit-fix.md`, `debug.md`, `feature.md`, `next-step.md`, `release-publish.md`, `research.md`, `review.md`.
- Полный справочник методики и нейтральных формулировок `references/prompt-forge.md`.
- Линтер промптов `scripts/lint-prompt.mjs` с маскированием блоков кода/inline-кода и строгим режимом `--strict`.
- Валидатор манифеста, правил, единственного видимого навыка `promptforge`, шаблонов и универсальности `scripts/validate.mjs` с поддержкой проверки произвольного каталога и сверки версий `plugin.json` / `package.json`.
- Воспроизводимый кроссплатформенный упаковщик без внешних зависимостей `scripts/package.mjs` (POSIX-пути `/` в ZIP и `dist/SHA256SUMS.txt`).
- Набор автотестов на встроенном `node:test` в `tests/` (`validate`, `context-scan`, `lint-prompt`, `package`).
- Open-source обвязка репозитория (`LICENSE` MIT, `.gitignore`, `package.json`, `.github/workflows/ci.yml` для `ubuntu-latest` и `windows-latest`).

### Fixed
- В `scripts/lint-prompt.mjs` исправлена проверка границ слов для кириллицы в режиме `--strict` (Unicode-совместимые границы вместо ASCII `\b`).
- В `scripts/validate.mjs` и `scripts/lint-prompt.mjs` удалены локальные привязки и заменены на общие проверки универсальности (отсутствие личных абсолютных путей и ссылок на ID прошлых сессий).
- Релизный ZIP-архив теперь собирается с POSIX-разделителями `/` для корректной распаковки на macOS, Linux и Windows.
