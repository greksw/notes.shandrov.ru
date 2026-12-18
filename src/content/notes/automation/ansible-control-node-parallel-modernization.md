---
title: "Modernizing an Ansible control node on AlmaLinux 10: parallel runtimes, roles and safe migration"
description: "A production-backed migration from legacy Ansible Core 2.16.19 to 2.22.1 without replacing system Python: isolated runtime, pilot inventory, access validation and the first service deployment."
category: "Automation & Configuration"
tags: ["ansible","almalinux","python","configuration-management","infrastructure-as-code","security","operations"]
published: 2026-12-18
updated: 2026-12-18
status: current
testedOn: ["AlmaLinux 10.3","Ansible Core 2.16.19","Ansible Core 2.22.1","Python 3.12 / 3.14.10","PostgreSQL 18.7","Forgejo 15.0.13"]
featured: false
lang: en
translationKey: "automation/ansible-control-node-parallel-modernization"
---

## Context and objective

A dedicated Ansible control node was already used for Linux patching and administrative playbooks. The original design is covered in [Ansible control node for production Linux patching](/notes/automation/ansible-control-node-linux-patching/).

By December 2026, the controller ran AlmaLinux 10.3. Existing playbooks covered package updates, connectivity, baseline security and monitoring. The goal was to build a reproducible environment for managing newly provisioned servers without disrupting existing operations.

**Results as of 17 December 2026:** the legacy runtime was retained; Ansible Core 2.22.1 was installed independently and passed smoke tests. Baseline validation and deployment of PostgreSQL, Forgejo, Caddy and observability components succeeded on a dedicated pilot VM.

Project role and host names are illustrative. Operational inventories, addresses, credentials, keys and internal network policies are not published.

## 1. Why avoid an in-place Ansible upgrade?

| Component | Retained legacy | Separate modern environment |
|---|---|---|
| Controller OS | AlmaLinux 10.3 | Same OS |
| Ansible Core | 2.16.19 | 2.22.1 |
| Controller Python | 3.12 | 3.14.10 |
| Configuration | `/etc/ansible/ansible.cfg` | Dedicated runtime |
| Inventory | Existing production | Localhost first, then pilot |
| Purpose | Existing workflows | New roles and gradual migration |

Python requirements, templating behavior and module and collection compatibility can change between major Ansible Core versions. Isolating the runtime makes it easier to distinguish automation compatibility problems from changes on the managed server.

Controller Python and managed-node Python are separate concerns. Local ping does not establish compatibility with every older OS. Verify the actual target interpreter for each managed OS family, particularly before migrating playbooks for Enterprise Linux 8.

## 2. Parallel runtime architecture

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

The first step was to back up the legacy environment and capture its effective configuration, version and inventory. A separate Python version was then installed from OS packages, followed by a virtual environment and a pinned Ansible Core release.

The following is a minimal illustrative installation fragment for a dedicated controller, not a replacement for the full preflight, backup and directory ownership and permission setup.

~~~bash
sudo dnf install python3.14 python3.14-pip
sudo mkdir -p /opt/ansible/venvs
sudo python3.14 -m venv /opt/ansible/venvs/core-2.22.1
sudo /opt/ansible/venvs/core-2.22.1/bin/python -m pip \
  install 'ansible-core==2.22.1'
sudo /opt/ansible/venvs/core-2.22.1/bin/python -m pip check
~~~

The version is pinned to describe this deployment, not to recommend installing it indefinitely. A maintained environment should also lock and validate Python dependencies and collection versions, keeping approved artifacts and checksums for offline installation when appropriate.

System `python3`, the global PATH and legacy `/etc/ansible/ansible.cfg` are not replaced. A dedicated activation script selects the modern runtime. Its essential settings can look like this:

~~~bash
source /opt/ansible/venvs/core-2.22.1/bin/activate
export ANSIBLE_HOME=/opt/ansible/runtime/core-2.22.1/home
export ANSIBLE_CONFIG=/opt/ansible/runtime/core-2.22.1/ansible.cfg
~~~

The deployed runtime also defines a dedicated inventory and collection path. Avoid mixing user-home, legacy and modern collections without checking lookup precedence.

## 3. Runtime acceptance

After activation, inspect the **effective** environment:

~~~bash
ansible --version
python --version
python -m pip check
ansible-config dump --only-changed
ansible-inventory --graph
ansible localhost -c local -m ansible.builtin.ping
~~~

The executable, Python version and configuration file should all belong to the same runtime.

| Check | Result |
|---|---|
| Legacy environment backup | Completed |
| Legacy Ansible 2.16.19 / Python 3.12 | Retained |
| Modern Ansible 2.22.1 / Python 3.14.10 | Confirmed |
| Python dependency check | PASS |
| Localhost ping | PONG, changed=false |
| Remote ping, facts and become on pilot | PASS |
| Repeat PostgreSQL and application DB run | changed=0 |

These results do not establish readiness across every production host. Retain the old runtime until each task class has been validated.

## 4. From standalone playbooks to a role-based project

A Linux baseline project was created in the new environment. Simplified and sanitized layout:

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

Responsibilities were separated rather than combined into one universal playbook:

- OS baseline and access validation;
- separate SSH/firewall access and trusted certificate management;
- PostgreSQL and the application database;
- installation of Forgejo from an approved artifact;
- HTTPS publication using Caddy;
- monitoring and security visibility.

A new service can reuse the base configuration rather than copying the entire setup. Roles should be selected according to the workload, not automatically applied to every host.

## 5. Access controls and a safe pilot

SSH host-key checking is enabled in the new environment. Establish key trust through a verified channel before connecting. Investigate a missing or changed host key instead of bypassing verification.

Minimal sanitized inventory:

~~~yaml
all:
  children:
    pilot:
      hosts:
        pilot-01:
          ansible_host: 192.0.2.10
          ansible_user: automation
~~~

Illustrative checks before running a selected playbook:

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

The examples use fictional parameters. Do not execute them against an operational inventory without checking scope and confirming access. The actual pilot playbooks required explicit authorization for state-changing steps, verified previous stages, took backups when needed and revalidated the established SSH/firewall policy.

Check mode supports only tasks that implement it. It does not replace functional validation, and diff mode can expose sensitive file contents. Credentials, private keys and production variables belong outside public Git.

## 6. First service deployment

A dedicated Git server was the first practical exercise for the redesigned automation environment:

~~~text
baseline / access
  -> observability pilot
  -> PostgreSQL 18.7 + application database
  -> verified Forgejo 15.0.13 artifact
  -> Caddy / HTTPS
  -> post-deployment acceptance
~~~

Each stage had its own role and acceptance boundary. Forgejo installation required a committed PostgreSQL pilot. The established SSH and firewall policy was checked again after application changes. PostgreSQL, Forgejo and Caddy deployments succeeded, and HTTPS was also checked from the controller.

A repeat run for PostgreSQL and its application database returned no changes. That is evidence of idempotence for those specific stages, not a claim that all project playbooks are fully idempotent.

[Read the Forgejo Git server deployment case study](/notes/automation/forgejo-almalinux-ansible-postgresql-caddy/).

## 7. Next migration stages

1. Version sanitized roles, playbooks, documentation and dependency manifests in a private operational repository.
2. Verify Python, collection and module compatibility for each OS family; keep necessary bootstrap operations separate.
3. Validate syntax, target sets, role tests and repeat runs on a canary.
4. Migrate existing production operations individually, using explicit limits, small batches and application validation.
5. Retire the old runtime only after an agreed period of operation and a documented return path.

A Git service alone does not mean CI/CD, automatic rollout or fleet migration has been completed. Those are future stages.

## Conclusion

The main improvement is separation of the working legacy environment, the new runtime and configuration projects. The redesigned automation demonstrated its usefulness on a dedicated pilot without making existing operations depend on a global Python or Ansible upgrade.

Ongoing work includes managed-host compatibility testing, collection version locks, change review and recovery tests.

## References

- [Ansible installation guide](https://docs.ansible.com/projects/ansible/latest/installation_guide/intro_installation.html)
- [Ansible release and maintenance policy](https://docs.ansible.com/projects/ansible/latest/reference_appendices/release_and_maintenance.html)
- [Check mode and diff mode](https://docs.ansible.com/projects/ansible/latest/playbook_guide/playbooks_checkmode.html)
