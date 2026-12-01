# 在NAS中重新部署编译，可以通过SSH登陆

---

## ✅ 这个方法的好处

| 对比           | 绿联图形界面“重新部署”     | SSH 命令行 `docker-compose build --no-cache` |
| -------------- | -------------------------- | -------------------------------------------- |
| 是否重新编译   | 不一定（看 yaml 有没有变） | ✅ **100% 会重新编译**                        |
| 是否使用缓存   | 可能使用缓存               | `--no-cache` 强制不用缓存                    |
| 能看到详细日志 | 可以（在日志界面）         | ✅ 终端实时输出，更直观                       |
| 操作速度       | 较慢（点来点去）           | ✅ 快（一条命令）                             |

---

## 🚀 SSH 操作步骤（完整版）

### 1️⃣ SSH 登录 NAS
```bash
ssh 你的NAS用户名@你的NASIP
# 例如：ssh wuzhongming@192.168.110.107
# 然后输入密码
```

### 2️⃣ 进入项目目录
```bash
cd /volume2/产品资料/应用软件/标签打印软件/hiprint

# 绿联的具体路径可能不同，根据你的实际情况调整

# 2. 强制重新构建（用 sudo）
sudo docker compose build --no-cache

# 3. 启动容器（用 sudo）
sudo docker compose up -d

# 4. 查看日志（用 sudo）
sudo docker compose logs -f

```

如果不确定路径，可以在绿联文件管理器里找到项目文件夹，右键查看“属性”或“路径”，复制过来。





### 4️⃣ 查看日志确认启动成功

```bash
docker-compose logs -f
```
按 `Ctrl+C` 退出日志查看。

---

## 💡 以后更新代码的两种方式任选

| 方式           | 操作                                      | 适用场景                   |
| -------------- | ----------------------------------------- | -------------------------- |
| **图形界面**   | 点“清除” → 点“重新部署”                   | 不想用命令行，习惯图形操作 |
| **SSH 命令行** | `docker-compose up -d --build --no-cache` | 追求速度，想看详细构建日志 |

两种方式效果一样，选你顺手的就行。

---

## ⚠️ 注意事项

1. **确保在项目目录执行**：`docker-compose` 命令需要在 `docker-compose.yaml` 文件所在的目录执行。
2. **如果提示找不到 `docker-compose` 命令**：绿联的 Docker 可能用的是 `docker compose`（有空格），试试：
   ```bash
   docker compose up -d --build --no-cache
   ```
3. **如果 SSH 提示权限不足**：命令前加 `sudo`：
   ```bash
   sudo docker-compose up -d --build --no-cache
   ```

---

## 🧪 你可以先试试


---

### 💡 “手动备份数据库”方法

直接在 NAS 的终端（或 SSH）里敲一行命令：

```
sudo docker exec postgres-hiprint pg_dump -U postgres postgres > "/volume2/产品资料/应用软件/吴忠明局域网打印机软件/数据库备份/backup_$(date +%F).sql"
```

*   这行命令的意思是：**让 NAS 上的 PostgreSQL 容器自己执行 `pg_dump`**，把数据导出来，存到 NAS 的共享文件夹里。
*   因为 `pg_dump` 就在那个容器里面，所以你**根本不需要在本地电脑上装客户端工具**。
*   `$(date +%F)` 会自动加上当天的日期，比如 `backup_2026-11-18.sql`，方便你区分不同天的备份。

### 总结一下
*   **DBeaver 手动备份**：需要本地有 `pg_dump`，适合临时、需要图形化操作时用。
*   **NAS 终端命令备份**：不需要本地装任何工具，适合你这种数据库在 NAS 上的场景，而且随时都能执行。
*   **自动备份容器**：一劳永逸，装好就不用手动管了，适合长期无人值守。