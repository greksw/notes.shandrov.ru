---
title: "Inventorying KOMPAS-3D, SOLIDWORKS and Siemens NX with KSC 15.1 Open API"
description: "How we mapped 62 CAD installations to 32 workstations and avoided counting viewers, SDKs and supporting components as complete products."
category: "Monitoring & Security"
tags: ["kaspersky", "ksc", "python", "inventory", "cad", "solidworks", "kompas-3d", "siemens-nx"]
published: 2026-10-20
updated: 2026-10-20
status: current
testedOn: ["Kaspersky Security Center 15.1", "Windows Server 2022", "Python 3.12.3", "KlAkOAPI 1.0.0.0"]
featured: false
lang: "en"
translationKey: "monitoring/ksc-openapi-cad-inventory"
---

## Objective
We needed versions and service packs by workstation. Viewers, configurations, API components and libraries would inflate the count. We queried Kaspersky Security Center inventory for 104 computers without polling each endpoint directly. The run returned 62 CAD installations on 32 workstations with zero API errors.

The public Python exporter and README are anonymized adaptations. The revised code has not had a separate end-to-end production run.

## Architecture

```text
Kaspersky Security Center 15.1 / Windows Server 2022
  Open API HTTPS:13299
    -> SSH tunnel (pilot) / trusted HTTPS (production)
    -> Linux / Python 3.12 / KlAkOAPI
       -> HostGroup.FindHosts: device list
       -> InventoryApi.GetHostInvProducts: installed software
    -> classify core CAD products
    -> XLSX + CSV
```

We enabled the security sections in MMC and created an internal account with read-only access to basic functionality and application inventory. The password stayed outside the source. A domain task running as SYSTEM configured Windows OpenSSH for trusted networks. The API itself does not require SSH.

## Python and KlAkOAPI
We verified the checksum when transferring KlAkOAPI.tar.gz from the installed KSC distribution. This build lacked setup.py and pyproject.toml, so we used PYTHONPATH:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install requests openpyxl
mkdir -p vendor
tar -xzf KlAkOAPI.tar.gz -C vendor --no-same-owner
export PYTHONPATH="$PWD/vendor/KlAkOAPI-1.0.0.0"
```

Get the library from Kaspersky. It is not in the public repository.

## Authentication and response structure
For an internal account, `KlAkAdmServer.Create` needed `internal_user=True`. The error changed from `Authentication failure` to `Authenticated user not authorized`. Read rights in MMC resolved it without granting write access.

`GetInvProductsList(KlAkParams())` returned a KlAkResponse with empty OutPars(). The inventory was in the KlAkParams returned by RetVal(). This installation used GNRL_EA_PARAM_1 instead of KLEVP_EA_PARAM_1:

```python
result = response.RetVal()
print(result.GetNames())  # ['GNRL_EA_PARAM_1']
products = result["GNRL_EA_PARAM_1"]
```

The catalog contained 2,884 records. We joined software to computers using HostGroup.FindHosts and GetHostInvProducts(host_id, KlAkParams()), then read DisplayName and DisplayVersion.

## Results

| CAD product | Version | Installations |
| --- | --- | ---: |
| SOLIDWORKS | 2019 SP03 | 8 |
| SOLIDWORKS | 2019 SP05.1 | 14 |
| SOLIDWORKS | 2023 SP05 | 5 |
| KOMPAS-3D | v16.1 | 6 |
| KOMPAS-3D | v19 | 19 |
| Siemens NX | 12.0.2 | 9 |
| Siemens NX | build 22.06.9220.00005, release unspecified | 1 |
| **Total** | | **62** |

SOLIDWORKS 2020 Document Manager API appeared in the catalog, but we found no full 2020 installation.

## Reporting and limits
`cad_hosts.xlsx` contains a workstation matrix, details, product sheets and version totals. The exporter also writes cad_hosts.csv and cad_errors.csv. Keep actual workstation names and exports out of GitHub.

These are the agents' latest reports. Check the last contact time independently. Verify TLS for routine runs. The diagnostic exception used a loopback SSH tunnel only.

## References
- [export_cad_hosts.py](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/ksc-cad-inventory/export_cad_hosts.py)
- [README.md](https://github.com/greksw/notes.shandrov.ru/blob/main/scripts/ksc-cad-inventory/README.md)
- [GitHub — KSC CAD Inventory](https://github.com/greksw/notes.shandrov.ru/tree/main/scripts/ksc-cad-inventory)
