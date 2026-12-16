---
title: "Veyon Fleet v1.6: управляемая миграция 82 Windows-компьютеров на 4.11.6 через GPO"
description: "Production-кейс обновления Veyon 4.11.3/4.11.4 до 4.11.6: автомат состояний, удаление Interception, контролируемые перезагрузки, контроль целостности, аудит и результат 82/82."
category: "Windows"
tags: ["veyon", "active-directory", "gpo", "powershell", "windows", "interception", "upperfilters", "fleet", "automation", "deployment", "audit", "rdp"]
published: 2026-12-16
updated: 2026-12-16
status: current
testedOn: ["Windows 10 Pro", "Veyon 4.11.3–4.11.6", "Active Directory GPO", "Windows PowerShell 5.1", "WMI/DCOM", "SYSVOL/NETLOGON"]
featured: false
lang: ru
translationKey: "windows/veyon-fleet-v16-controlled-migration"
---

В декабре 2026 года завершили миграцию **82 доменных Windows-компьютеров** с Veyon 4.11.3/4.11.4 на закреплённую версию **4.11.6**. Изменения включали безопасный вывод Interception из стека клавиатуры и мыши, поэтапные перезагрузки, защиту от повторной установки и независимую проверку результата.

**Результат на 16 декабря:** 82 из 82 машин целевой группы имеют **исторически подтверждённый** статус Fleet `Success / Verified`. Это накопленный показатель по нескольким аудитам. Он **не означает**, что 82 компьютера были одновременно доступны в одном опросе.

> Имена организаций, ПК и пользователей, домены, OU, группы GPO, внутренние IP, реальные хеши корпоративных пакетов и производственные пути не раскрываются. Публичный код — адаптированные примеры, а не побайтовые копии production-сценариев.

## Причина перехода к Fleet

В прежних установках Veyon присутствовал фильтр-драйвер **Interception**. На части ПК наблюдались нестабильные RDP-сеансы. В [документации Veyon](https://docs.veyon.io/en/latest/admin/platform-notes.html) указано, что Interception может мешать RDP и должен быть отключён и удалён при таком сценарии.

Одного `Windows/UseInterceptionDriver=false` было недостаточно: драйвер мог продолжать работать и присутствовать в `UpperFilters`. Просто разослать новую версию EXE означало бы проигнорировать опасный этап удаления драйверов ввода.

Задача состояла в том, чтобы сохранить системные `kbdclass` / `mouclass` и фильтры защиты, исключить автоматические перезагрузки при пользовательских сеансах, корректно обрабатывать повторные старты и различать недоступность ПК с ошибкой миграции.

Это продолжение [диагностики Interception и RDP](/ru/notes/windows/veyon-interception-rdp-troubleshooting/) и [проекта Veyon с AD/GPO](/ru/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/).

## Архитектура

~~~text
AD: пилотная группа компьютеров
        |
GPO -> Computer Startup Script (LOCAL SYSTEM)
        |
Fleet: OS guards, mutex, контроль состояния
        |
NETLOGON: закреплённый PowerShell + манифест + EXE + JSON
        |
SHA256 / Authenticode / service / config / firewall
        |
Локально: state.json + rollout.log
        |
Fleet Control -> CSV -> Morning Audit
~~~

Действующий Startup Script сверял опубликованный пакет с закреплённым SHA256. Аналогично сравнивались копии скрипта в SYSVOL на двух контроллерах домена. Доставка новой версии шла через отдельную пилотную GPO; старое задание развёртывания было исключено из пилота, чтобы не восстановить прежнюю конфигурацию. Для серверных Windows, DC и неподдерживаемых 32-битных систем предусмотрены ограничения области применения.

**Важно:** Computer Startup выполняется при загрузке Windows, а не обычном `gpupdate`. Поэтому `gpresult` может показывать применённую политику при состоянии Fleet `NotStarted`.

## Конечный автомат развёртывания

| Stage | Условие и действие |
| --- | --- |
| `New` / `NotStarted` | Нет `state.json`. Проверка ОС, старой задачи, резервное копирование реестра и оценка Interception |
| `AwaitingReboot1` | Отключено использование Interception, но фильтры/драйверы ещё активны; нужна согласованная перезагрузка |
| `AwaitingReboot2` | Штатный деинсталлятор вызван, `UpperFilters` проверены; требуется следующая загрузка |
| `ReadyToUpgrade` | Контроль стека ввода пройден; можно запускать закреплённый установщик |
| `Success` | Проверены версия Veyon, служба, конфигурация и безопасность ввода |

`ReadyToUpgrade` — обычно **промежуточный этап в той же загрузке**, а не отдельная обязательная перезагрузка. Если Interception уже отсутствовал, машина могла пройти `New → ReadyToUpgrade → Success` за один старт.

Сценарий не выполнял автоматических перезагрузок. При ошибке фиксировал `FAILED` в журнале и оставлял последнее записанное состояние для разбора.

## Управление перезагрузками и пользовательскими сеансами

Перед **каждой** перезагрузкой оператор проверял активные и отключённые сеансы:

~~~powershell
$PC = 'PC-LAB-01'
quser /server:$PC
"QUSER_EXITCODE=$LASTEXITCODE"
qwinsta /server:$PC
"QWINSTA_EXITCODE=$LASTEXITCODE"
~~~

Отключённый сеанс — всё ещё пользователь с потенциально несохранёнными документами. Код `quser=1` сам по себе не является доказательством отсутствия сеансов: необходим текст ответа и `qwinsta`. При ошибке RPC процесс останавливается. После подтверждения окна обслуживания и завершения сеансов выполнялась обычная перезагрузка **без `/f`**.

После каждого старта оператор сверял `state.json` и `rollout.log`, а не отправлял следующую перезагрузку вслепую.

## Проверка Interception и UpperFilters

Чтение текущих классовых фильтров Windows без изменения реестра:

~~~powershell
$Classes = @{
  Keyboard = '{4D36E96B-E325-11CE-BFC1-08002BE10318}'
  Mouse    = '{4D36E96F-E325-11CE-BFC1-08002BE10318}'
}
foreach ($Item in $Classes.GetEnumerator()) {
  $Path = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\$($Item.Value)"
  $Key = Get-Item -LiteralPath $Path -ErrorAction Stop
  [pscustomobject]@{
    Class = $Item.Key
    Filters = (@($Key.GetValue('UpperFilters')) -join ', ')
  }
}
~~~

В ожидаемом состоянии `kbdclass` и `mouclass` сохранены; `keyboard` и `mouse` от Interception отсутствуют в соответствующих `UpperFilters`; драйверы Interception не запущены.

**Никогда не очищайте UpperFilters целиком и не удаляйте файлы драйверов вручную.** На одном из компьютеров штатный деинсталлятор вернул код `1`, но дальнейшая предметная проверка фильтров и новая загрузка подтвердили отсутствие Interception. Код `1` сам по себе не является разрешением продолжать: проверка состояния обязательна.

## Ошибка аудитора: Stopped не равно NotInstalled

Первоначальный аудитор принимал драйверы только в состоянии `Stopped`. После полного удаления один ПК имел `sc.exe query keyboard/mouse` с кодом **1060** — службы **не установлены**. Изначально их поля оставались пустыми, поэтому корректная установка попадала в `NeedsReview`.

Локальный аудитор исправили: успешно выполненный CIM-запрос с отсутствующей службой означает `NotInstalled`. Ошибка CIM, RPC или недоступный хост **не должны** превращаться в `NotInstalled` или `Verified`.

~~~powershell
# Фрагмент: только после успешного подключения CIM
$drivers = @(Get-CimInstance -CimSession $session -ClassName Win32_SystemDriver -Filter "Name='keyboard' OR Name='mouse'" -ErrorAction Stop)
$keyboard = 'NotInstalled'
$mouse = 'NotInstalled'
foreach ($d in $drivers) {
  if ($d.Name -eq 'keyboard') { $keyboard = [string]$d.State }
  if ($d.Name -eq 'mouse')    { $mouse = [string]$d.State }
}
$driversSafe = $keyboard -in @('Stopped','NotInstalled') -and $mouse -in @('Stopped','NotInstalled')
~~~

`driversSafe` — только часть проверки. Итоговое `Verified` требует также `Stage=Success`, Veyon 4.11.6, `VeyonService=Running` и безопасных `UpperFilters`.

## Идемпотентность и уже установленная целевая версия

Пакет v1.6 использовал закреплённые SHA256 PowerShell, EXE и конфигурации, проверку Authenticode, список разрешённых исходных версий `4.11.3.0` / `4.11.4.0` / `4.11.6.0`, контроль TCP/11100, службы и конфигурации. Новая установка выполнялась с `/S /NoMaster /NoInterception`.

Если 4.11.6 уже установлена, EXE повторно не запускается: это зависит от сравнения обнаруженной и целевой версии. Однако скрипт **может исправить конфигурацию или firewall**, если состояние отличается от эталона. Поэтому такой повторный запуск не является строго read-only.

Один ранее обновлённый ПК без `state.json` завершил `New → ReadyToUpgrade → Success` после одной согласованной перезагрузки, без лишнего установочного цикла.

## Аудит: текущая доступность и история

Morning Audit обрабатывал компьютеры партиями и создавал `fleet-all.csv`, `fleet-pending.csv`, `fleet-attention.csv`, `fleet-changes.csv` и `summary.txt`.

В одном из последних полных опросов были **57 текущих Verified**, **23 недоступных** и **2 доступных исключения**. Недоступные компьютеры с ранее подтверждённым `Verified` не считались откатившимися.

| Результат | Значение |
| --- | --- |
| `Verified` | Набор проверок успешно выполнен сейчас |
| `NeedsReview` | Машина доступна, но не выполнены критерии |
| `UnreachableOrError` | Нет достоверного результата текущего опроса |

Историческое подтверждение — запись о прошлой успешной проверке, **не доказательство текущей доступности**.

## Результаты и ограничения

К 16 декабря 2026 года последняя рабочая станция прошла `AwaitingReboot1 → AwaitingReboot2 → ReadyToUpgrade → Success`, а отдельный аудит подтвердил `Verified`. Накопленный результат — **82/82** устройств целевой группы. Известный неподдерживаемый x86-компьютер был исключён заранее и не входил в эти 82.

Подтверждены работа Fleet, версия 4.11.6, VeyonService и отсутствие активного Interception на момент проверок. Не заявляем нулевой простой, отсутствие всех инцидентов или окончательно устранённый RDP-конфликт без длительного наблюдения.

**Версия 4.11.6 — закреплённая цель этого завершённого проекта, а не последний релиз:** 4.11.7 уже выпущена в декабре 2026 года. Для неё нужен отдельный цикл проверки.

## Материалы

- [Обезличенные материалы Fleet и read-only аудит на GitHub](https://github.com/greksw/veyon-gpo-deployment/tree/main/fleet-v1.6)
- [Interception, RDP и UpperFilters](/ru/notes/windows/veyon-interception-rdp-troubleshooting/)
- [Veyon, Active Directory и GPO](/ru/notes/windows/veyon-workgroup-ad-authentication-gpo-diagnostics/)
- [Veyon: platform notes](https://docs.veyon.io/en/latest/admin/platform-notes.html)
- [Veyon: установка и /NoInterception](https://docs.veyon.io/en/latest/admin/installation.html)
- [Veyon: release notes](https://docs.veyon.io/en/latest/admin/release-notes.html)
