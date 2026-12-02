### NAS 重新部署（SSH 强制重编译）

**为何用 SSH**：`--no-cache` 100% 重编译、实时看日志、一条命令更快。

**步骤**
```bash
ssh 用户名@NASIP          # 如 ssh wuzhongming@192.168.110.107
cd /volume2/产品资料/应用软件/标签打印软件/hiprint
sudo docker compose build --no-cache
sudo docker compose up -d
sudo docker compose logs -f   # Ctrl+C 退出
```

**更新代码二选一**：图形界面「清除→重新部署」；或 `docker compose up -d --build --no-cache`。

**排错**
- 命令须在 `docker-compose.yaml` 所在目录执行。
- 找不到 `docker-compose` → 改用带空格的 `docker compose`。
- 权限不足 → 命令前加 `sudo`。

**手动备份数据库**（容器内自带 pg_dump，本地无需装工具，`$(date +%F)` 自动加日期）
```bash
sudo docker exec postgres-hiprint pg_dump -U postgres postgres > "/volume2/产品资料/应用软件/吴忠明局域网打印机软件/数据库备份/backup_$(date +%F).sql"
```