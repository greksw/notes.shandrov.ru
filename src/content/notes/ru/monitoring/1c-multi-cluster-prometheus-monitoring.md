---
title: "Мониторинг параллельных кластеров 1С 8.3 и 8.5 через Prometheus: version-aware collector и новые правила"
description: "Эволюция мониторинга 1С от одного instance к двум: раздельные cluster/component metrics, freshness и missing data, 72 успешных теста и reload Prometheus без перезапуска."
category: "Мониторинг и безопасность"
tags: ["1c","prometheus","grafana","node-exporter","systemd","textfile-collector","alerting","observability"]
published: 2026-12-19
updated: 2026-12-19
status: current
testedOn: ["AlmaLinux 9","1C:Enterprise 8.3.27.2325","1C:Enterprise 8.5.4.2072","Prometheus","node_exporter textfile collector"]
featured: false
lang: ru
translationKey: "monitoring/1c-multi-cluster-prometheus-monitoring"
---

## Контекст

Ранее на production-сервере 1С уже работала [схема мониторинга одного экземпляра через node_exporter textfile collector](/ru/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/). Она контролировала активность системной службы, количество процессов ragent/rmngr/rphost, открытые listener'ы и актуальность результата collector.

В декабре 2026 года на том же AlmaLinux-сервере появился [параллельный пилот 1С 8.5](/ru/notes/applications/1c83-1c85-parallel-clusters-almalinux/), рядом с действующей 8.3. Старые проверки продолжали работать, но стали недостаточны для нового контура: простой подсчёт ragent по имени мог показывать «OK», даже если нужная версия остановлена.

Потребовалось модернизировать локальный collector и внедрить отдельные правила для 8.5, не ломая существующие алерты 8.3.

Имена внутренних узлов, URL мониторинга, названия организаций и исходные production-файлы не публикуются. Имена метрик и PromQL ниже в новых примерах иллюстративные; они показывают модель, а не полный контракт развёрнутого collector.

## 1. Что изменилось в архитектуре

| Параметр | 8.3 | 8.5 |
| --- | --- | --- |
| Build | 8.3.27.2325 | 8.5.4.2072 |
| Instance | default | pilot |
| Server agent / cluster manager | 1540 / 1541 | 2540 / 2541 |
| Worker range | 1560–1591 | 2560–2591 |
| Административный RAS | По конфигурации 8.3 | 2545 |
| Метрики | Существующий контракт + раздельное состояние | Раздельное состояние и новые правила |

~~~text
1C 8.3 cluster ----+
                   |
1C 8.5 cluster ----+--> version-aware collector (oneshot)
                   |             |
RAS / licensing ---+             v
                           atomic .prom file
                                 |
                           node_exporter
                                 |
                             Prometheus
                         /               \
             existing 8.3 rules       new 8.5 rules
                         \               /
                          Grafana / alerts
~~~

На стороне Linux обновлённый collector версии 2.0.0 предназначен для контроля двух экземпляров. Он сохраняет совместимость с прежней схемой и добавляет раздельные семейства метрик кластера и компонентов, информации о collector, его успешности, listener'ов и состояния служб.

PostgreSQL, ОС, сети и пользовательские прикладные операции остаются отдельными слоями мониторинга.

## 2. Почему pgrep -x больше недостаточен

Предположим, что одновременно работает по одному ragent обеих версий.

~~~bash
pgrep -x ragent
~~~

Команда вернёт PID, но не укажет, какой из них относится к 8.3 и какой к 8.5. Если один экземпляр упадёт, общий count останется больше нуля.

Чтобы отличить процессы, collector должен сопоставлять их с ожидаемым экземпляром, фактическим путём /proc/PID/exe, версией и принадлежностью service/cgroup. Версия бинарника сама по себе также не является уникальным ключом, если на одном build запущено несколько экземпляров.

Проверка listener'а включает ожидаемый номер порта и владельца сокета. Любой процесс, слушающий 2541, не обязательно является нужным rmngr.

Для управления состоянием служб полезны два разных измерения:

- ActiveState — работает ли unit сейчас;
- UnitFileState — соответствует ли политика автозапуска ожидаемой.

При этом oneshot collector закономерно бывает inactive между запусками. Его нельзя проверять как постоянно работающий daemon.

## 3. Модель метрик с ограниченной cardinality

Стабильный ключ для кластера:

~~~text
host identity + cluster role/name + platform build
~~~

В Prometheus host identity обычно приходит из labels scrape target. Состояние компонента добавляет ограниченное перечисление component, а listener — ожидаемый port.

Ниже условный пример exposition. Префикс example_1c_ и имена labels выбраны для статьи, поэтому перед использованием в Grafana или правилах нужно заменить их фактической схемой exporter.

~~~text
example_1c_cluster_service_up{cluster="legacy",build="8.3.27.2325"} 1
example_1c_cluster_service_up{cluster="pilot",build="8.5.4.2072"} 1
example_1c_cluster_service_enabled{cluster="legacy",build="8.3.27.2325"} 1
example_1c_cluster_service_enabled{cluster="pilot",build="8.5.4.2072"} 1

example_1c_component_processes{cluster="legacy",build="8.3.27.2325",component="ragent"} 1
example_1c_component_processes{cluster="pilot",build="8.5.4.2072",component="ragent"} 1

example_1c_component_listener_up{cluster="legacy",build="8.3.27.2325",component="rmngr",port="1541"} 1
example_1c_component_listener_up{cluster="pilot",build="8.5.4.2072",component="rmngr",port="2541"} 1
~~~

Не добавляю в labels PID, имя пользователя, имя медицинской/финансовой ИБ, идентификатор сеанса, текст ошибки, пароль или строку подключения. Эти значения часто меняются, создают избыточную cardinality или раскрывают чувствительную информацию.

Не считаю точное число rphost универсальным требованием. Проверять нужно минимально допустимое состояние и отдельно оценивать нагрузку. RAS или лицензирующий компонент может быть необязательным для одного контура и обязательным для другого — этот факт должен быть отражён в ожидаемом inventory.

## 4. Freshness и совместимость с прежним контрактом

В архитектуре с textfile collector генерация метрик и scrape разделены во времени. Старый корректный .prom файл может оставаться доступен, даже если collector перестал выполняться.

Поэтому полезны независимые сигналы:

1. up — доступность node_exporter как scrape target.
2. node_textfile_scrape_error — корректность чтения textfiles.
3. Время последнего успешного выполнения collector — как значение отдельной gauge, не как sample timestamp.
4. Состояние каждого ожидаемого кластера и компонента.

Локальный collector должен писать во временный файл в том же каталоге, не оканчивающийся на .prom, валидировать exposition и атомарно заменять готовый файл. Если генерация неуспешна, старый файл не должен получать новое время успешного выполнения.

Ранний вариант collector использовал прежние имена метрик, на которые уже ссылались production rules и dashboard. При обновлении до multi-instance модели важно сохранять значения старого контракта для 8.3, а новые labels публиковать в отдельных семействах. Не нужно незаметно изменять смысл старого unlabelled gauge на сумму двух версий.

В production новая версия collector была внедрена с отдельными cluster/component метриками, а девять существующих правил 1С сохранены. Старый monitoring baseline должен оставаться работоспособным на протяжении перехода.

## 5. Отсутствие данных, нулевое значение и старый результат

Эти три ситуации требуют разной диагностики:

| Ситуация | Что она означает |
| --- | --- |
| Метрика = 0 | Collector наблюдает неисправность соответствующего объекта |
| Series отсутствует | Нужный объект не представлен в результате либо данные исчезли |
| Series = 1, но timestamp collector старый | Отображается прежнее состояние, которое уже нельзя считать актуальным |

Пример проверки явно неработающего экземпляра:

~~~promql
example_1c_cluster_service_up == 0
~~~

Пример проверки возраста collector, при условном интервале 30 секунд и пороге 120 секунд:

~~~promql
time() - example_1c_collector_timestamp_seconds > 120
~~~

Такой threshold выбирается по фактическому timer/scrape/evaluation interval. Если timestamp series исчезнет, выражение вернёт пустой результат, а не alert. Поэтому требуется дополнительная проверка отсутствия метрик.

Для одного известного экземпляра пример:

~~~promql
absent_over_time(
  example_1c_cluster_service_up{
    instance="app.example.net:9100",
    cluster="pilot",
    build="8.5.4.2072"
  }[5m]
)
~~~

Для большого парка лучше иметь независимый источник ожидаемых кластеров, описанный конфигурацией или inventory. Условно:

~~~promql
(example_1c_expected_cluster_info == 1)
unless on (instance, cluster, build)
example_1c_cluster_service_up
~~~

Этот источник expected должен быть независим от проверяемого collector и содержать согласованные идентификаторы. Если оба сигнала исчезнут одновременно, такой anti-join тоже перестанет работать. Отдельно контролируйте доступность inventory, scrape target и уникальность ключей; при нескольких jobs/репликах предусмотрите соответствующие labels.

Эти PromQL-примеры демонстрируют способы обнаружения отказа, а не точный набор восьми внедрённых правил.

## 6. Статическая проверка и функциональные тесты

Перед загрузкой новых правил недостаточно убедиться, что YAML выглядит корректно. Синтаксическая проверка не проверяет, что выражение действительно сработает при исчезновении series.

В тестовой модели нужно воспроизвести как минимум:

| Сценарий | Ожидаемое поведение |
| --- | --- |
| Обе платформы активны | Нет alert по доступности |
| 8.3 остановлена, 8.5 доступна | Тревога относится только к 8.3 |
| 8.5 остановлена, 8.3 доступна | Тревога относится только к 8.5 |
| Обязательный listener отсутствует | Срабатывание по правильному компоненту |
| Необязательный RAS выключен | Нет ложного alert |
| Collector перестал обновлять файл | Срабатывание freshness |
| Кластер исчез из набора series | Срабатывание missing-data проверки |
| Переход и восстановление | Alert возвращается в inactive после нормализации |

Это рекомендуемая тестовая матрица; она не является полным списком 72 тестов оригинальной реализации.

Используйте promtool, соответствующий установленной версии Prometheus:

~~~bash
# Пути условные: используйте staging-копии своего пакета.
promtool check rules ./1c-pilot.rules.yml
promtool test rules ./1c-pilot.tests.yml
promtool check config ./prometheus.yml
~~~

Фиксируйте версию проверенного пакета/контрольные суммы и убедитесь, что именно проверенные файлы поступят в утверждённый deployment. Тесты работают на моделируемых данных, поэтому не нужно выключать production 1С ради каждого сценария.

В данном проекте результат тестирования новых правил составил **72/72 PASS**.

## 7. Внедрение правил без перезапуска Prometheus

Новые правила добавлялись к действующей конфигурации, а не заменяли старую группу. Для такого изменения применялся reload процесса Prometheus через SIGHUP: перезапуск сервиса и обрыв накопленной истории для изменения rule_files не требовались.

Общий порядок:

~~~text
capture current state / rule inventory
        |
prepare staging config + rules
        |
promtool check + functional tests
        |
explicit approval + install validated files
        |
reload Prometheus (SIGHUP)
        |
check loaded rules + health + PID + data freshness
~~~

В конкретной эксплуатации захватывался PID Prometheus до и после операции. Подтверждённый результат:

| Проверка | Результат |
| --- | --- |
| Существующие правила 1С | 9, сохранены |
| Добавленные правила 8.5 | 8 |
| Правила 1С после reload | 17 |
| Функциональные тесты promtool | 72/72 PASS |
| PID Prometheus | Не изменился |
| Health новых правил | 8/8 ok |
| Состояние новых правил | inactive при проверке штатного режима |

Именно комбинация этих сигналов подтверждает корректную загрузку правил без перезапуска Prometheus. Inactive на здоровом контуре — нормальное состояние выражений, но не доказательство доставки тестового уведомления в Alertmanager или другой канал.

Для read-only post-check можно использовать штатный HTTP API с рабочего loopback или аутентифицированного административного endpoint:

~~~bash
curl -fsS 'http://127.0.0.1:9090/-/ready'
curl -fsS 'http://127.0.0.1:9090/api/v1/rules' |
  jq -r '.data.groups[] | .rules[] |
    select(.type == "alerting") |
    [.name, .health, .state] | @tsv'
~~~

Пример выводит имена/состояния alerting rules локально; не публикуйте полные raw ответы с внутренними labels и annotations. Если используется HTTPS, проверяйте доверие к сертификату, а не обходите его.

Дополнительно сверяют конфигурацию загрузки, результат последнего reload, ожидаемые серии, ошибки вычисления правил и активность collector. Для rollback нужна предыдущая конфигурация и безопасно восстановимые файлы правил; после возврата их снова валидируют и выполняют reload.

## 8. Grafana: два экземпляра — два набора состояния

Предлагаемая структура dashboard:

~~~text
1C application server
  ├─ Node exporter / textfile health
  ├─ Collector freshness
  ├─ 8.3.27.2325 / legacy
  │    ├─ service active / enabled
  │    ├─ ragent / rmngr / rphost
  │    └─ required listeners
  ├─ 8.5.4.2072 / pilot
  │    ├─ service active / enabled
  │    ├─ ragent / rmngr / rphost
  │    ├─ required listeners
  │    └─ administration / licensing components
  └─ Database and host resources
~~~

Вместо общего Stat «1С доступна» удобно использовать отдельные ряды/панели по cluster и build либо переменные dashboard с явно выбранным экземпляром. При отсутствии данных панель должна показывать No data, а не ноль или зелёный OK по умолчанию. Учитывайте отдельные причинные алерты: scrape down, stale collector и cluster down.

Схема Grafana — рекомендуемая организация визуализации; завершённый новый dashboard в этом кейсе не подтверждается. Подтверждено внедрение новых метрик и правил Prometheus.

## Итог

После запуска 1С 8.5 рядом с 8.3 наблюдаемость перестроена с подсчёта процессов на проверку конкретных экземпляров и компонентов. Collector версии 2.0.0 внедрён, старый monitoring contract сохранён, а восемь новых правил успешно загружены без перезапуска Prometheus. Матрица функциональных тестов прошла 72/72 проверки.

Метрики показывают инфраструктурную работоспособность двух экземпляров. Они не доказывают доступность каждой ИБ, выполнение бизнес-операций, нагрузочные характеристики, фактический источник клиентских лицензий или успешную доставку уведомлений.

## Связанные материалы и документация

- [Параллельные кластеры 1С 8.3 и 8.5 на AlmaLinux](/ru/notes/applications/1c83-1c85-parallel-clusters-almalinux/)
- [Предыдущая single-instance схема мониторинга 1С](/ru/notes/monitoring/1c-enterprise-prometheus-textfile-monitoring/)
- [Prometheus: recording rules and syntax check](https://prometheus.io/docs/prometheus/latest/configuration/recording_rules/)
- [Prometheus: Unit testing for rules](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)
- [Prometheus: alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)
- [Prometheus: query functions](https://prometheus.io/docs/prometheus/latest/querying/functions/)
- [node_exporter: Textfile Collector](https://github.com/prometheus/node_exporter#textfile-collector)
