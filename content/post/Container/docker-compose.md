---
title: "Docker Compose：常用指令、docker-compose.yml 寫法、資料持久化與 healthcheck"
author: "Bill.Lin"
date: 2021-07-26T02:21:13+08:00
draft: false
tags: ["Docker", "Docker Compose", "DevOps", "Container", "Microservices", "YAML"]
description: "Docker Compose 的常用指令、docker-compose.yml 的 services、volumes 與 networks 寫法，具名 volume 與 external network，以及 healthcheck"
categories: ["Container"]
aliases:
  - /post/DevOps/Docker-compose/

---

## 概述

> **版本說明**：`docker-compose`（帶連字號，v1 Python 實作）自 2023 年 7 月已停止維護（EOL）。現行版本為 `docker compose`（空格，v2 Go 實作，已整合進 Docker Desktop 與 Docker Engine）。本文使用 `docker compose` 指令；從 V1 升級要改哪些地方，見 [Docker Compose V2 遷移指南](/post/container/docker-compose-v2-migration/)。

在現代應用程式開發中，一個專案往往由多個服務組成，例如前端、後端 API、資料庫、快取等。這些服務各自運行在不同的容器中，而 Docker Compose 正是為了解決這種多容器應用程式的定義與管理而生。

Docker Compose 允許您使用一個 YAML 檔案 (`docker-compose.yml`) 來定義應用程式的所有服務、網路和儲存卷，然後透過單一指令啟動、停止或管理整個應用程式堆疊。這極大地簡化了開發、測試和部署的流程。

## 常用 Docker Compose 指令

以下是 Docker Compose 的一些常用指令，用於管理您的多容器應用程式：

| 指令 | 說明 | 範例 |
| :--- | :--- | :--- |
| `docker compose version` | 顯示 Docker Compose 的版本資訊。 | `docker compose version` |
| `docker compose --help` | 顯示 Docker Compose 的幫助訊息。 | `docker compose --help` |
| `docker compose up` | 建立並啟動所有服務的容器。容器已存在時，只重新建立設定或 image 變更過的服務（掛載的 volume 保留）。 | `docker compose up` |
| `docker compose up -d` | 在背景模式 (detached mode) 啟動並建立所有服務的容器。 | `docker compose up -d` |
| `docker compose down` | 停止並移除容器與 Compose 建立的網路；volume 預設保留。 | `docker compose down` |
| `docker compose down -v` | 同上，並刪除 Compose 檔宣告的具名 volume 與容器的匿名 volume，資料會消失。 | `docker compose down -v` |
| `docker compose exec <service_name> <command>` | 在指定服務的容器中執行指令。 | `docker compose exec microService /bin/bash` |
| `docker compose ps` | 列出所有服務的容器狀態。 | `docker compose ps` |
| `docker compose top` | 顯示服務容器的運行進程。 | `docker compose top` |
| `docker compose logs <service_name>` | 顯示指定服務容器的日誌輸出。 | `docker compose logs microService` |
| `docker compose config` | 驗證 `docker-compose.yml` 檔案的語法是否正確，並顯示解析後的配置。 | `docker compose config` |
| `docker compose config -q` | 靜默模式驗證配置，只在有錯誤時輸出訊息。 | `docker compose config -q` |
| `docker compose restart <service_name>` | 重新啟動指定服務的容器。若未指定服務，則重新啟動所有服務。 | `docker compose restart microService` |
| `docker compose start <service_name>` | 啟動指定服務的容器。若未指定服務，則啟動所有已停止的服務。 | `docker compose start microService` |
| `docker compose stop <service_name>` | 停止指定服務的容器。若未指定服務，則停止所有運行中的服務。 | `docker compose stop microService` |

### 常用組合指令

```bash
# 驗證配置後，停止並重新啟動所有服務
docker compose config -q && docker compose down && docker compose up -d
```

## `docker-compose.yml` 檔案結構詳解

`docker-compose.yml` 是 Docker Compose 的核心配置檔案，它使用 YAML 語法來定義應用程式的服務。

> **Docker Compose v2 注意**：Compose 檔案格式版本 2.x 以後，`version:` 欄位已無意義（被忽略）。Compose v2（`docker compose` 指令）不再需要此欄位，新範例已移除。

```yaml
# 定義應用程式中的所有服務 (即容器)
services:
    # 自訂服務名稱，例如 'microService'、'web'、'db' 等
    microService:
        # 指定服務所使用的 Docker 映像檔
        image: my_image:1.0
        # 定義容器的名稱，方便識別和管理
        container_name: ms_01
        # 埠映射：將主機埠映射到容器埠 (HOST_PORT:CONTAINER_PORT)
        ports:
            - "8081:8080" # 將主機的 8081 埠映射到容器的 8080 埠
        # 儲存卷映射：將主機路徑映射到容器路徑 (HOST_PATH:CONTAINER_PATH)
        volumes:
            - ./microService:/app # 將主機的 ./microService 目錄映射到容器的 /app 目錄
        # 指定服務所連接的網路
        networks:
            - my_network # 連接到名為 'my_network' 的網路
        # 定義服務的啟動順序依賴關係
        # 注意：depends_on 只保證服務啟動順序，不保證服務內部應用程式完全就緒
        # 可搭配 https://github.com/vishnubob/wait-for-it 或其他健康檢查機制確保服務可用
        depends_on:
            - redis # microService 服務會在 redis 服務啟動後才啟動
            - mysql # microService 服務會在 mysql 服務啟動後才啟動
        # 範例：等同於 `docker run -d -p 8081:8080 -v ./microService:/app --network my_network`

    redis:
        image: redis:6.0.8 # 使用 Redis 6.0.8 映像檔
        ports:
            - "6379:6379" # 映射 Redis 預設埠
        volumes:
            # 映射 Redis 配置檔，讓容器使用自訂配置
            - /app/redis/redis.conf:/etc/redis/redis.conf
            # 映射 Redis 資料目錄，實現資料持久化
            - /app/redis/data:/data
        networks:
            - my_network
        # 覆寫容器的預設啟動指令，讓 Redis 使用指定的配置檔啟動
        command: redis-server /etc/redis/redis.conf

    mysql:
        image: mysql:8.4 # LTS 版本；5.7 已 EOL（2023-10-31）
        # 設定 MySQL 容器的環境變數
        environment:
            MYSQL_ROOT_PASSWORD: '123456' # 設定 root 使用者的密碼
            MYSQL_ALLOW_EMPTY_PASSWORD: 'no' # 不允許 root 密碼為空
            MYSQL_DATABASE: 'my_test_db' # 建立一個名為 'my_test_db' 的資料庫
            MYSQL_USER: 'bill' # 建立一個名為 'bill' 的使用者
            MYSQL_PASSWORD: 'user_pwd' # 設定 'bill' 使用者的密碼
        ports:
            - "3306:3306" # 映射 MySQL 預設埠
        volumes:
            # 映射 MySQL 資料目錄，實現資料持久化
            - /app/mysql/db:/var/lib/mysql
            # 映射 MySQL 配置檔
            - /app/mysql/conf/my.cnf:/etc/my.cnf
            # 映射初始化腳本目錄，容器啟動時會執行此目錄下的 .sh 或 .sql 腳本
            - /app/mysql/init:/docker-entrypoint-initdb.d
        networks:
            - my_network
        # 8.0 常見的 command: --default-authentication-plugin=mysql_native_password 在 8.4 已移除，
        # 加上去 MySQL 會無法啟動。外部客戶端連不上時，改用支援 caching_sha2_password 的新版客戶端或驅動程式

# 定義應用程式使用的網路
networks:
    my_network: # 自訂網路名稱，所有服務將在此網路中互相通訊

# 定義應用程式使用的儲存卷 (可選，如果服務中直接使用匿名卷或綁定掛載則不需要在此定義)
# volumes:
#     my_data: # 自訂儲存卷名稱
```

## 資料持久化與網路

上面的範例用綁定掛載（`/app/mysql/db`）保存資料，路徑綁死在某一台主機上，換一台機器就要先建好目錄，權限也常出問題。只需要「資料不要跟著容器消失」時，用 Docker 管理的具名 volume 比較單純；要和另一個 Compose 專案的服務互通時，用事先建立的 external network：

```yaml
services:
  mysql:
    image: mysql:8.4
    volumes:
      - mysql_data:/var/lib/mysql    # 具名 volume，位置由 Docker 管理
    networks:
      backend:
        aliases:
          - db                       # 同一個網路上的容器，也可以用 db 這個名字連到它

volumes:
  mysql_data:

networks:
  backend:
    external: true                   # 先執行 docker network create backend
```

- `docker compose down` 只移除容器與這個檔案建立的網路，具名 volume 會保留；加上 `-v`（`--volumes`）才會一起刪除
- external network 的生命週期不歸這個專案管：Compose 不會建立或刪除它，網路不存在時 `up` 直接失敗
- MySQL 的資料目錄、設定檔與初始化腳本怎麼掛載，見 [Docker MySQL](/post/container/docker-mysql/)；bridge、host 等網路模式與容器之間的 DNS，見 [Docker 網路模式](/post/container/docker-network/)

## Healthcheck 與 depends_on condition

基本的 `depends_on` 只保證容器啟動順序，不等待服務實際就緒。搭配 `healthcheck` 可確保依賴服務真正可用後再啟動 app：

```yaml
services:
  db:
    image: mysql:8.4
    environment:
      MYSQL_ROOT_PASSWORD: rootpassword
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 30s

  app:
    image: my-app
    depends_on:
      db:
        condition: service_healthy  # 等 DB healthcheck 通過再啟動
```

`condition` 有三個值：

| condition | 意思 |
|-----------|------|
| `service_started` | 容器已啟動（只寫服務名稱時的行為） |
| `service_healthy` | healthcheck 回報 healthy |
| `service_completed_successfully` | 容器執行完畢且結束碼為 0，適合初始化用的一次性容器 |

## 參考資料

- Docker Docs — Compose file reference, Networks（`external`：網路由外部管理，不存在時回報錯誤）：<https://docs.docker.com/reference/compose-file/networks/>
- Docker Docs — Compose file reference, Services（`networks` 底下的 `aliases`）：<https://docs.docker.com/reference/compose-file/services/>
- Docker Docs — docker compose down（預設不刪具名 volume，`--volumes` 才會刪；external 的網路與 volume 永遠不刪）：<https://docs.docker.com/reference/cli/docker/compose/down/>
- Docker Docs — docker compose up（設定或 image 變更過的服務才會重建，掛載的 volume 保留）：<https://docs.docker.com/reference/cli/docker/compose/up/>
- MySQL — Option and Variable Changes for MySQL 8.4（`default_authentication_plugin` 在 8.4.0 移除）：<https://dev.mysql.com/doc/mysqld-version-reference/en/optvar-changes-8-4.html>
