# Changelog

All notable changes to PromptForge are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
