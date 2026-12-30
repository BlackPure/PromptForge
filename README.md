# PromptForge — эталонные промпты для Antigravity

Плагин-наставник без внешних зависимостей: по команде `/promptforge` ведёт короткое интервью и превращает ответы в полный рабочий промпт для агента — с фактами из текущего диалога и проекта. Работает с любым стеком и любым проектом.

## Что делает

- выбирает режим: `audit-fix`, `feature`, `debug`, `review`, `research`, `refactor-migrate`, `release-publish`, `system-ops`;
- автоматически определяет среду исполнения и платформенные инварианты (`references/env-guardrails.json`: Android+root, Windows PowerShell 5.1, Linux privileged);
- проверяет готовый промпт на слова-триггеры, утечки секретов и операционную безопасность (`OP_SAFETY_RULES` в `scripts/lint-prompt.mjs`, `riskTier` и `safetyGates` в `scripts/score-prompt.mjs`);
- по команде `/promptforge` включает интерактивный режим: сначала спрашивает «что хочешь?», потом предлагает 2–3 варианта A/B/C и ведёт диалог только о промпте;
- в режиме `next-step` формулирует промпт для следующего шага уже идущего диалога — его можно вставить обратно в тот же чат;
- сам делает read-only разведку проекта (`git status`, версии, команды сборки, тесты, артефакты), если пользователь дал только цель;
- проверяет готовый промпт на слова-триггеры и подсказывает нейтральные инженерные формулировки (`scripts/lint-prompt.mjs`);
- вытаскивает из запроса цель, артефакт, ограничения, порядок, критерии приёмки и формат отчёта;
- если данных не хватает — не задаёт лишних вопросов в одношаговом режиме, а фиксирует разумные допущения и всё равно выдаёт готовый промпт;
- не выполняет целевую задачу, а создаёт текст задания для другого диалога (или запускает его после явной команды `выполняй`);
- для аудита-и-исправления жёстко задаёт порядок: факты → дефекты → падающие репро-тесты → только потом исправления → тесты после каждой группы → финальная проверка.

## Установка

Требования: Antigravity и Node.js `>= 20`. Целевой каталог плагинов:

- Windows: `%USERPROFILE%\.gemini\config\plugins\prompt-forge`
- macOS / Linux: `~/.gemini/config/plugins/prompt-forge`

### Вариант 1: из GitHub Release ZIP

Скачайте `prompt-forge-2.1.0.zip` и `SHA256SUMS.txt` со страницы [GitHub Releases](https://github.com/BlackPure/PromptForge/releases).

**Windows (PowerShell):**

```powershell
$dest = "$env:USERPROFILE\.gemini\config\plugins\prompt-forge"
Get-FileHash .\prompt-forge-2.1.0.zip -Algorithm SHA256
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
Expand-Archive -LiteralPath .\prompt-forge-2.1.0.zip -DestinationPath $dest -Force
node "$dest\scripts\validate.mjs"
```

**macOS / Linux (bash):**

```bash
sha256sum -c SHA256SUMS.txt   # macOS: shasum -a 256 -c SHA256SUMS.txt
DEST="$HOME/.gemini/config/plugins/prompt-forge"
rm -rf "$DEST"
mkdir -p "$DEST"
unzip -q prompt-forge-2.1.0.zip -d "$DEST"
node "$DEST/scripts/validate.mjs"
```

### Вариант 2: через `git clone`

**Windows (PowerShell):**

```powershell
git clone https://github.com/BlackPure/PromptForge.git
Set-Location PromptForge
npm run release:check
$dest = "$env:USERPROFILE\.gemini\config\plugins\prompt-forge"
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
Expand-Archive -LiteralPath .\dist\prompt-forge-2.1.0.zip -DestinationPath $dest -Force
node "$dest\scripts\validate.mjs"
```

**macOS / Linux (bash):**

```bash
git clone https://github.com/BlackPure/PromptForge.git
cd PromptForge
npm run release:check
DEST="$HOME/.gemini/config/plugins/prompt-forge"
rm -rf "$DEST"
mkdir -p "$DEST"
unzip -q dist/prompt-forge-2.1.0.zip -d "$DEST"
node "$DEST/scripts/validate.mjs"
```

После установки перезапустите Antigravity, если плагин не появился в разделе Plugins.

### Обновление

Для установки новой версии скачайте свежий релизный ZIP (или выполните `git pull` и `npm run package`), замените содержимое каталога плагина и повторно запустите `node "<путь-к-плагину>/scripts/validate.mjs"`.

## Универсальность

Плагин не привязан к конкретному проекту, продукту, языку или стеку. Он работает с любым репозиторием или папкой:

- Antigravity Plugin (`plugin.json`);
- Node.js / TypeScript (`package.json`, `pnpm`/`yarn`/`npm`);
- Python (`pyproject.toml`, `requirements.txt`, `pytest`);
- Rust (`Cargo.toml`, `cargo test`);
- Go (`go.mod`, `go test ./...`);
- .NET (`*.csproj`, `*.sln`, `dotnet test`);
- JVM (`pom.xml`, `build.gradle`), Make, Docker;
- любые другие проекты: если манифест не распознан, PromptForge всё равно составит промпт и явно пометит неизвестные места как «уточнить».

`context-scan.mjs` сам определяет стек и доступные факты; название проекта, версия, команды сборки и тестов берутся из его реального состояния, а не из шаблона.

## Как пользоваться

### Интерактивный режим `/promptforge`

1. В любом диалоге отправьте:

   ```text
   /promptforge
   ```

2. Агент спросит, что вы хотите, и предложит меню из 5–6 пунктов.
3. Выберите цифру или напишите коротко; если лень — `решай сам`.
4. Агент прочитает проект (только чтение) и предложит 2–3 варианта промпта **A / B / C** с рекомендуемым по умолчанию.
5. Выберите букву, скажите `решай сам` или допишите требования.
6. Получите один готовый блок кода. Далее: `утверждаем` / `короче` / `строже` / `заново` / `выход`.
7. Чтобы запустить последний промпт прямо в этом диалоге, напишите `выполняй` — только тогда агент выходит из PromptForge и начинает исполнять.

Пока режим активен, агент не меняет файлы, не собирает артефакты и не делает commit/push — только ведёт диалог о промпте.

### Режим одной фразы

1. Откройте **новый диалог** (или уже идущий диалог, если плагин вклюён).
2. Достаточно одной короткой фразы:
   - `Сформулируй промпт для следующего шага: собрать MyApp.exe и опубликовать v1.2.3 на GitHub`
   - `Сформулируй эталонный промпт для моего агента: <задача>`
   - `Перепиши этот запрос в полный рабочий промпт: <сырой текст>`
   - `Проверь мой промпт на полноту и перепиши его: <текст>`
3. Получите готовый промпт в блоке кода.
4. Для продолжения уже начатой работы отправьте этот блок обратно в тот же диалог (или скопируйте в другой рабочий диалог).

Если плагин вызван в уже идущем диалоге, после выдачи промпта напишите: `Выполняй этот промпт` — тогда агент переключится из режима составления в режим исполнения.

## Файлы

| Файл | Назначение |
|---|---|
| `plugin.json` | манифест плагина, версия, ссылки и стартовые подсказки |
| `package.json` | zero-dependency метаданные и npm-скрипты проверки/сборки |
| `LICENSE` | лицензия MIT |
| `CHANGELOG.md` | история изменений в формате Keep a Changelog |
| `rules/AGENTS.md` | всегда активные правила PromptForge |
| `skills/promptforge/SKILL.md` | единственный видимый навык: интерактивный `/promptforge` (меню, варианты A/B/C, выход) |
| `references/prompt-forge.md` | полная методика и контракт ответа (справочник, в меню `/` не показывается) |
| `mcp_config.json` | регистрация stdio MCP-сервера `prompt-forge` (`pf_scan`, `pf_check`, `pf_render`, `pf_templates`) |
| `hooks.json` | опциональный read-only guardrail (`PreToolUse`) для активных сессий `/promptforge` |
| `templates/audit-fix.md` | эталонный шаблон «аудит → репро-тесты → исправления» |
| `templates/next-step.md` | шаблон продолжения уже идущего диалога |
| `templates/release-publish.md` | шаблон «сборка артефакта → проверка → commit/tag/push → GitHub Release» |
| `templates/refactor-migrate.md` | шаблон рефакторинга и миграции с характеристическими тестами |
| `templates/subagent-or-plan.md` | шаблон планирования и параллельных субагентов |
| `templates/ui-frontend.md` | шаблон UI/фронтенд-задач (доступность, адаптивность, консоль) |
| `templates/perf-optimize.md` | шаблон оптимизации производительности (baseline до/после) |
| `templates/feature.md` | шаблон фичи/доработки |
| `templates/debug.md` | шаблон отладки |
| `templates/review.md` | шаблон ревью |
| `templates/research.md` | шаблон исследования |
| `scripts/validate.mjs` | проверка целостности, синхронности версий, MCP/hooks и универсальности плагина |
| `scripts/context-scan.mjs` | универсальный read-only снимок проекта (теги, CI, монорепы, инструкции, `.promptforge.json`) |
| `scripts/lint-prompt.mjs` | проверка формулировок и утечек секретов (`--strict`, `--json`, `--autofix`) |
| `scripts/score-prompt.mjs` | билингвальный (RU/EN) скорер качества по 9 блокам, телам секций и бюджету длины |
| `scripts/render-prompt.mjs` | гидрация шаблонов фактами проекта (`compact`, `standard`, `strict`) |
| `scripts/pf.mjs` | единый CLI: `scan`, `templates`, `render`, `check` (с fact-grounding), `guard` |
| `scripts/mcp-server.mjs` | zero-dep stdio JSON-RPC 2.0 MCP-сервер (NDJSON и `Content-Length`) |
| `scripts/readonly-guard-hook.mjs` | fail-open `PreToolUse` хук для режима `/promptforge` |
| `scripts/package.mjs` | воспроизводимая кроссплатформенная сборка ZIP с POSIX-путями `/` и `SHA256SUMS.txt` |
| `tests/` | автотесты на встроенном `node:test` (`validate`, `context-scan`, `lint-prompt`, `package`) |
| `.github/workflows/ci.yml` | CI на `ubuntu-latest` и `windows-latest` (валидация, тесты, сборка архива) |

## Разработка и проверка

Проект использует только встроенные модули Node.js — установка зависимостей (`npm install`) не требуется.

```bash
npm run validate
npm test
npm run package
```

Или одной командой:

```bash
npm run release:check
```

Ожидаемый вывод `npm run validate` (или `node scripts/validate.mjs`):

```text
templates: audit-fix.md, debug.md, feature.md, next-step.md, perf-optimize.md, refactor-migrate.md, release-publish.md, research.md, review.md, subagent-or-plan.md, ui-frontend.md
PromptForge manifest/rules/skill/templates: OK
PromptForge universality: OK
```

Сборка `npm run package` создаёт в каталоге `dist/` (игнорируется git):

- `dist/prompt-forge-2.0.0.zip` — детерминированный архив строго по белому списку файлов плагина с POSIX-разделителями `/`;
- `dist/SHA256SUMS.txt` — контрольная сумма SHA-256.

## Лицензия

Проект распространяется под лицензией [MIT](LICENSE).
