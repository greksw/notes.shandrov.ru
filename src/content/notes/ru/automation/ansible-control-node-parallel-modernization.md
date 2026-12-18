---
title: "Модернизация Ansible control node на AlmaLinux 10: параллельные runtime, роли и безопасная миграция"
description: "Практический кейс перехода от legacy Ansible Core 2.16.19 к 2.22.1 без замены системного Python: изолированный runtime, pilot inventory, контроль доступа и первый сервисный deployment."
category: "Автоматизация и конфигурация"
tags: ["ansible","almalinux","python","configuration-management","infrastructure-as-code","security","operations"]
published: 2026-12-18
updated: 2026-12-18
status: current
testedOn: ["AlmaLinux 10.3","Ansible Core 2.16.19","Ansible Core 2.22.1","Python 3.12 / 3.14.10","PostgreSQL 18.7","Forgejo 15.0.13"]
featured: false
lang: ru
translationKey: "automation/ansible-control-node-parallel-modernization"
---

## Задача и исходное состояние

В эксплуатации уже был выделенный Ansible control node для обновления Linux-серверов и выполнения административных playbooks. Предыдущая схема описана в [статье о production-обновлении Linux](/ru/notes/automation/ansible-control-node-linux-patching/).

К декабрю 2026 года контроллер работал на AlmaLinux 10.3. Накопились playbooks для обновлений, проверки доступности, базовой безопасности и мониторинга. Вместо разовой переустановки всего Ansible требовалось создать воспроизводимую среду для управления конфигурациями новых серверов, не нарушив существующую эксплуатацию.

**Результат на 17 декабря 2026 года:** старый runtime сохранён, новый Ansible Core 2.22.1 установлен и прошёл smoke-тесты. На отдельной пилотной VM успешно выполнены базовые проверки и развёртывание PostgreSQL, Forgejo, Caddy и компонентов наблюдаемости.

Имена проектных ролей и хостов ниже условные. Действующие inventory, адреса, учётные данные, ключи и внутренние сетевые политики не публикуются.

## 1. Почему не обновлять существующий Ansible на месте

| Компонент | Legacy, сохранён | Modern, отдельная среда |
|---|---|---|
| ОС контроллера | AlmaLinux 10.3 | Та же ОС |
| Ansible Core | 2.16.19 | 2.22.1 |
| Python контроллера | 3.12 | 3.14.10 |
| Конфигурация | `/etc/ansible/ansible.cfg` | Отдельный runtime |
| Inventory | Действующий production | Сначала localhost, затем pilot |
| Назначение | Существующие процедуры | Новые роли и поэтапная миграция |

Между этими версиями изменились Python-требования, поведение templating и совместимость модулей и коллекций. Без отдельной среды сложно понять, вызвана ли ошибка новым runtime или изменением управляемого сервера.

Критический момент: Python на control node и Python на managed node — разные компоненты. Успешный локальный ping не означает, что новая версия поддерживает все старые ОС. Проверять нужно фактический интерпретатор каждого семейства managed hosts, особенно перед переносом playbooks для Enterprise Linux 8.

## 2. Параллельная архитектура

~~~text
AlmaLinux 10.3 control node
  |
  +-- Legacy: core 2.16.19 / Python 3.12
  |     /etc/ansible + existing playbooks
  |
  +-- Modern: core 2.22.1 / Python 3.14.10
        /opt/ansible/
          venvs/core-2.22.1/
          runtime/core-2.22.1/
            activate.sh
            ansible.cfg
            inventory.yml
            collections/
            home/
          projects/
            linux-baseline/
          artifacts/
~~~

Первый шаг — резервная копия старой среды и фиксация эффективной конфигурации, версии и inventory. Затем была установлена дополнительная версия Python из пакетов ОС, создан venv и установлен конкретный релиз ansible-core.

Ниже минимальный иллюстративный фрагмент установки для отдельного контроллера; он не заменяет полный preflight, backup и подготовку каталогов с владельцами и правами.

~~~bash
sudo dnf install python3.14 python3.14-pip
sudo mkdir -p /opt/ansible/venvs
sudo python3.14 -m venv /opt/ansible/venvs/core-2.22.1
sudo /opt/ansible/venvs/core-2.22.1/bin/python -m pip \
  install 'ansible-core==2.22.1'
sudo /opt/ansible/venvs/core-2.22.1/bin/python -m pip check
~~~

Версия зафиксирована для воспроизводимости именно этого кейса, а не как рекомендация устанавливать её бессрочно. Для долгосрочной эксплуатации следует фиксировать и проверять также зависимости Python и версии используемых collections; для офлайн-установки хранить одобренные артефакты с контрольными суммами.

Не изменяются системный `python3`, глобальный PATH и старый `/etc/ansible/ansible.cfg`. Новой средой управляет отдельный activation script. Пример его основных переменных:

~~~bash
source /opt/ansible/venvs/core-2.22.1/bin/activate
export ANSIBLE_HOME=/opt/ansible/runtime/core-2.22.1/home
export ANSIBLE_CONFIG=/opt/ansible/runtime/core-2.22.1/ansible.cfg
~~~

В рабочей реализации отдельно определены inventory и путь collections. Не надо смешивать коллекции из пользовательского home, legacy и modern без проверки приоритетов поиска.

## 3. Приёмка runtime

После активации проверяется **эффективная** среда:

~~~bash
ansible --version
python --version
python -m pip check
ansible-config dump --only-changed
ansible-inventory --graph
ansible localhost -c local -m ansible.builtin.ping
~~~

Путь executable, версия Python и конфигурационный файл в выводе должны относиться к одной среде.

| Проверка | Итог |
|---|---|
| Backup старой среды | Выполнен |
| Legacy Ansible 2.16.19 / Python 3.12 | Сохранён |
| Modern Ansible 2.22.1 / Python 3.14.10 | Подтверждён |
| Проверка Python-зависимостей | PASS |
| Localhost ping | PONG, changed=false |
| Удалённые ping, facts и become на pilot | PASS |
| Повторный прогон PostgreSQL и прикладной БД | changed=0 |

Не следует считать эти результаты подтверждением готовности всех production hosts. Старый runtime остаётся доступным до проверки каждого класса задач.

## 4. От разрозненных playbooks к проекту ролей

В новой среде создан проект Linux baseline. Упрощённая структура (имена обезличены):

~~~text
linux-baseline/
  inventories/
    pilot/
      hosts.yml
  playbooks/
    postgresql-pilot.yml
    forgejo-pilot.yml
    caddy-pilot.yml
    observability-pilot.yml
  roles/
    core/
    access/
    management_access/
    pki/
    postgresql/
    postgresql_database/
    forgejo/
    caddy/
    node_exporter/
  tools/
  tests/
~~~

Вместо одного универсального playbook ответственность разделена:

- базовая политика ОС и проверка доступа;
- отдельно управление SSH/firewall и доверенными сертификатами;
- PostgreSQL и прикладная база;
- установка Forgejo из одобренного артефакта;
- публикация HTTPS через Caddy;
- мониторинг и контроль безопасности.

Для каждого нового сервиса можно повторно использовать основу вместо копирования всего сценария. Не нужно автоматически включать все роли для всех hosts: роли и inventory выбираются по назначению сервера.

## 5. Контроль доступа и безопасный pilot

В новой среде включён host-key checking. Ключи SSH проверяются по доверенному каналу до подключения; неизвестный или изменённый host key требует расследования, а не отключения проверки.

Минимальный обезличенный inventory:

~~~yaml
all:
  children:
    pilot:
      hosts:
        pilot-01:
          ansible_host: 192.0.2.10
          ansible_user: automation
~~~

Пример локальных проверок перед применением конкретного playbook:

~~~bash
ansible-playbook -i inventories/pilot/hosts.yml \
  playbooks/postgresql-pilot.yml --limit pilot-01 --syntax-check

ansible-playbook -i inventories/pilot/hosts.yml \
  playbooks/postgresql-pilot.yml --limit pilot-01 --list-hosts

ansible -i inventories/pilot/hosts.yml pilot-01 -m ansible.builtin.ping
ansible -i inventories/pilot/hosts.yml pilot-01 -m ansible.builtin.setup \
  -a 'filter=ansible_python*'
ansible -i inventories/pilot/hosts.yml pilot-01 -b \
  -m ansible.builtin.command -a 'id -u'
~~~

Примеры используют условные параметры; не запускайте их с реальным inventory без проверки scope и подтверждения доступа. В pilot playbooks для изменения состояния использовались явная авторизация, проверка предыдущих этапов, backup при необходимости и повторная валидация существующей политики SSH/firewall.

`--check` полезен лишь для задач, которые его поддерживают. Он не заменяет функциональный тест, а `--diff` нельзя бездумно включать для файлов с credentials. Секреты, закрытые ключи и производственные переменные должны храниться отдельно от открытого Git.

## 6. Первый сервисный deployment

Практическим испытанием нового подхода стал отдельный Git-сервер:

~~~text
baseline / access
  -> observability pilot
  -> PostgreSQL 18.7 + application database
  -> verified Forgejo 15.0.13 artifact
  -> Caddy / HTTPS
  -> post-deployment acceptance
~~~

Каждый этап имел отдельную роль и границу допуска. В частности, Forgejo не устанавливался до проверки завершённого PostgreSQL pilot. Контроль SSH и firewall повторялся после прикладных изменений. Получены успешные результаты развёртывания PostgreSQL, Forgejo и Caddy; HTTPS проверен также с контроллера.

Повторный прогон PostgreSQL и его прикладной БД завершился без изменений. Это конкретное свидетельство идемпотентности этих этапов, а не утверждение, что все playbooks проекта уже полностью идемпотентны.

[Подробности развёртывания Git-сервера Forgejo](/ru/notes/automation/forgejo-almalinux-ansible-postgresql-caddy/).

## 7. Дальнейшая миграция

Модель может развиваться поэтапно:

1. Версионировать обезличенные роли, playbooks, документацию и перечень зависимостей в закрытом рабочем репозитории.
2. Для каждого семейства ОС проверить Python, collections и модули, а нужные bootstrap-задачи оставить отдельными.
3. Проверять синтаксис, target set, тесты ролей и повторный прогон на canary.
4. Переносить production-процедуры по одной, с ограничением `--limit`, небольшими партиями и проверкой прикладного состояния.
5. Удалять legacy runtime только после согласованного периода работы и документированного способа возврата к прежней среде.

Платформа Git сама по себе не означает, что CI/CD, автоматический rollout или миграция всех серверов завершены. Это следующие этапы.

## Итог

Основное улучшение — разделение рабочего legacy-окружения, нового runtime и конфигурационных проектов. Новая автоматизация уже доказала применимость на пилотном сервере, а старые операции не зависели от замены Python или глобального обновления Ansible.

Для дальнейшей эксплуатации необходимы тестирование совместимости всех managed hosts, закрепление версий коллекций, ревью изменений и проверка восстановления.

## References

- [Ansible installation guide](https://docs.ansible.com/projects/ansible/latest/installation_guide/intro_installation.html)
- [Ansible release and maintenance policy](https://docs.ansible.com/projects/ansible/latest/reference_appendices/release_and_maintenance.html)
- [Check mode and diff mode](https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_checkmode.html)
