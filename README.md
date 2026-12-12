# Nav

轻量级、可商用的多用户导航系统。Go 单静态二进制 + React/TypeScript/Tailwind（`go:embed` 内嵌），SQLite/MySQL 双模，Redis 自动回退 SQL Cache。

## 快速开始

```bash
cd nav
make build                 # 先构建前端，再编译后端
./bin/nav                  # 默认 /data 数据目录，:8443 HTTPS
```

首次访问 `https://localhost:8443` 会进入安装向导（SQLite 可一键完成；选 MySQL 需填 DSN 并重启容器以切换后端）。没有挂载证书时自动生成自签证书到 `/data/certs`。

Docker 运行（默认 SQLite，数据持久化到 volume，certs 目录只读挂载）：

```bash
docker compose up -d --build
```

本仓库仅包含生产环境，不含任何模拟/调试构建，也不提供一键登录、种子注入或源码打包下载等调试端点。如需本地调试，请在仓库外自行维护独立副本，不要把调试能力引入生产镜像。

## 核心能力

- 用户管理：注册开关、角色（owner/admin/user）、级别（free/pro/enterprise）、免费用户上限 99（可配）。后台可**启用/禁用账号**（即时踢下线）、**重置密码**（留空不改）、**删除账号**（级联清理收藏/分组/令牌/会话/身份，审计保留），并展示每个账号的收藏与分组用量。自锁保护：不能禁用/降级/删除自己，不能改 owner 角色，不能禁用或删除最后一个 active owner。
- 等级配额：`free` 200 收藏 / 20 分组 / 2 令牌，`pro` 2000 / 100 / 10，`enterprise` 不限，owner/admin 不受个人配额限制。配额只统计个人内容（公共导航 `user_id=0` 不计入），超限返回 `403 quota_exceeded`，降级只拦截新增、不删数据。详见 `docs/REQUIREMENTS.md`。
- 导航：站点公共导航（管理员/AI 管理）与个人收藏物理分离；六种模板 + 第七种 `canvas` 拖放布局（12 列网格、拖拽移动、右下角缩放、自动避让、持久化，`/:username` 只读展示）；`/:username` 公开收藏夹，未登录只看到 `is_public=1`。首页为分类侧栏 + 卡片网格（分类计数、分组折叠、单组渐进加载 32 条、移动端侧栏转横向 chips），支持上千条收藏仍可流畅浏览。
- 首页范围：未登录只显示公开站点导航；登录后默认显示个人收藏，可一键切换到公共导航。搜索始终优先「我的收藏」，下方按个人偏好选择是否附带「公共导航」结果；默认范围与附带开关由每个账号自己保存。
- 收藏：无级分组、一条收藏可属于多个分组、公开性可单独设置。
- **关联书签（软链接）**：`POST /api/bookmarks/{id}/save` 创建指向源书签的实时软链接（`source_id`），而非复制副本——源标题、URL、图标与健康状态变更会实时继承；`/go/{id}` 解析到源条目并在其上计点击。删除源书签时，所有指向它的链接会自动物化为独立条目，不会变成死链。卡片显示关联徽标，可一键解绑（copy-on-write，解绑后成为独立书签）。
- **分组合并（挂载）**：分组可通过 `source_group_id` 合并另一分组的内容，把源分组的**公开条目**（严格 `is_public=1`）投影进来，并递归投影子孙分组为虚拟分组；站点分组与个人分组均可挂载（站点分组需管理员）。支持叠加模式：在合并分组内添加自己的收藏，按规范 URL / canonical_id 去重，本地条目覆盖投影条目。带环检测，防止分组互为来源形成死循环。可用别名重命名挂载入口，取消挂载（detach）时保留已继承的名称与图标。

- 统计：点击来源地区（GeoIP + CF-IPCountry 回退）、来源站点、热门链接、按天趋势，IP 可脱敏。
- 链接探测：浏览器头 GET（只读响应头）、405/501 回退 HEAD、同域 Cookie 重定向链、CDN 5xx 单次重试、忽略证书、局域网开关、元数据与图标自动抓取（失败生成 SVG）。
- 审计与滚动存储、计划任务、备份轮转：SQLite 用 `VACUUM INTO`，MySQL 用 `mysqldump --single-transaction` 真备份（密码不进命令行）。
- 统一身份认证：对接 `wimotek/OAuth`（面板与登录按钮均显示为 `wimotek/OAuth`，不绑定特定厂商），OIDC Discovery 自动解析全部端点，PKCE S256，首次登录可绑定本地账号或注册（可禁用），支持 SLO 与 `prompt=login` 切换账号。后台需显式 **Link** 并验证 discovery 成功后才启用登录按钮；**Unlink** 只停用、保留配置。
- API + MCP JSON-RPC webhook + AI 提示词接口。
- 浏览器书签 HTML / Nav JSON 导入，按时间/地区/链接过滤导出。
- Cloudflare Turnstile、内置 OIDC Provider、通用 OAuth2/社交登录适配器（GitHub、OIDC、`oauth2`），以及专用 wimotek/OAuth 适配器。管理后台「wimotek/OAuth」分区提供 4 参数配置、**Link**（实时 discovery + 端点 + 耗时，成功才启用登录）、**Unlink**（停用但保留配置）、回调地址一键填入，以及内置 IdP 的端点清单与客户端管理（`GET|POST /api/oidc/clients`、`DELETE /api/oidc/clients/{id}`）。
- 套餐配额可在后台「站点设置 → 套餐配额」编辑：free / pro / enterprise 三档的收藏、分组、令牌上限与公开主页开关，0 表示不限，保存即生效（见 `PUT /api/admin/settings` 的 `tiers` 字段）。站点图标 `favicon.ico` 随前端内嵌。

## 配置

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `NAV_ADDR` | `:8443` | HTTPS 监听地址 |
| `NAV_HTTP_ADDR` | 空 | 设置后启动 HTTP→HTTPS 跳转 |
| `NAV_DATA_DIR` | `/data` | 数据库、证书、备份、GeoIP 库 |
| `NAV_CERT_DIR` | `/certs` | 只读证书目录：`fullchain.pem` + `privkey.pem` |
| `NAV_DB_MODE` | `sqlite` | `sqlite` 或 `mysql` |
| `NAV_MYSQL_DSN` | 空 | MySQL DSN |
| `NAV_REDIS_ADDR` | 空 | 为空/不可用则自动用 SQL Cache |
| `NAV_ISSUER` | 空 | 外部访问地址（OIDC issuer） |
| `NAV_MAX_FREE_USERS` | `99` | 免费用户上限 |
| `NAV_ALLOW_LAN_PROBE` | `true` | 是否允许探测私网地址 |
| `NAV_AUDIT_RETENTION_DAYS` / `NAV_CLICK_RETENTION_DAYS` | `365` / `180` | 滚动保留天数 |
| `NAV_BACKUP_KEEP` | `14` | 备份保留份数 |
| `NAV_MYSQLDUMP_PATH` | 自动探测 | `mysqldump` 或 `mariadb-dump` 路径 |

### wimotek 统一身份认证

管理后台 → **wimotek/OAuth**（Issuer 支持任意 OIDC 服务，提示为通用示例 `https://auth.example.com`）只需填四项：`OAUTH_ISSUER`、`OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET`、`OAUTH_REDIRECT_URI`（回调地址等于 `<站点地址>/auth/callback`，面板可一键填入/复制，保存前会校验必须以此结尾）。也可用同名环境变量（`NAV_OAUTH_*`）首次启动注入，见 `deploy/.env.example`。授权/令牌/用户信息/JWKS/登出端点全部从 `/.well-known/openid-configuration` 自动发现。保存配置后点 **Link**：实时解析 discovery 并显示端点与耗时，**只有验证成功才会启用登录页的 wimotek/OAuth 按钮**；**Unlink** 停用该登录方式但保留四项配置，可随时重新 Link。修改任意配置会自动失效 Link，需重新验证。Client Secret 永不下发浏览器（Admin API 读取时脱敏，留空保存表示不变）。首次 SSO 登录进 `user_oauth_identities`，可在用户管理中解绑（最后一个登录方式不可解绑）。同一页面下方还有「内置 OIDC 提供者」区块，用于本站作为 IdP 给 agent/外部系统接入。

### 首页范围与搜索偏好

顶栏「个人偏好」可设置两个账号级字段（同时可选首页模板）：

| 字段 | 默认 | 行为 |
| --- | --- | --- |
| `default_scope` | `mine` | 登录后首页默认显示个人收藏；设为 `site` 则默认显示公共导航。会话内手动切换优先，保存新偏好后立即生效。 |
| `search_include_site` | `true` | 搜索结果先列「我的收藏」，是否在下方额外列「公共导航」结果。关闭后只搜个人收藏。 |

未登录访客的范围恒为 `site`，且 `/api/bootstrap` 只返回 `user_id=0 AND is_public=1` 的记录，不会泄露任何个人收藏或站点私有条目。偏好只能由 `PUT /api/me` 修改（写自己），管理员改用户资料不会重置他人偏好；`default_scope` 非法值返回 400。

**升级注意**：这两个字段是 `users` 表的新列，首次启动会自动 `ALTER TABLE` 补齐（SQLite/MySQL 均兼容，重复执行幂等），无需手工迁移；旧账号自动获得 `mine` / `true` 默认值。回滚到旧二进制时旧代码不读这两列，数据不会丢失，但新偏好会失效。

### 卡片与收藏入口

- 首页不再放模板切换条，7 种模板（grid / cards / compact / magazine / terminal / focus / canvas）统一在「个人偏好」里选，选定后首页立即生效。
- 每张卡片底部是常驻工具条：登录访客在公共导航上看到「★ 收藏到我的收藏夹 / 复制链接 / 分享」，自己的收藏则是「复制 / 分享 / 编辑 / 删除」。触屏设备没有 hover，工具条同样常驻，点击区域放大到 30px。
- 点星标调用 `POST /api/bookmarks/{id}/save`：创建指向源书签的**实时软链接**（按规范化 URL 去重，scheme/host 大小写、结尾斜杠都不算新条目），已收藏的卡片显示实心星并禁用。目标分组规则是「同名分组 → 账号唯一的顶级分组 → 新建『收藏夹』」，保证点完能立刻在自己的收藏里找到。对该链接的编辑会触发 copy-on-write（解绑为独立书签），删除源书签时链接自动物化，不会失效。

可选：把 MaxMind `GeoLite2-City.mmdb` 放到 `/data` 启用城市级统计。

### 公共导航种子数据

`seed/nav3-public.json` 是一份可直接导入的公共导航样例（11 个分类 / 63 个分组 / 1948 个站点，来源 <https://nav3.cn/>，数据取自其公开前端，上游为 GPL-3.0，**商用或再分发前请自行确认授权**）。它不会被 `go:embed` 打进二进制，只有显式导入才生效。

```bash
# 幂等导入：已有同 URL 站点直接跳过，只补缺失分组
go run ./cmd/navimport -file seed/nav3-public.json -data /data

# 清空站点公共导航后重新导入（只影响 user_id=0，不触碰个人收藏）
go run ./cmd/navimport -file seed/nav3-public.json -data /data -reset
```

导入写的是 `user_id=0 AND is_public=1`，即匿名访客可见的公共导航；分组按「分类 → 分组」两级建树，站点图标写入 `icon_url`，`/icon/{id}` 在库内没有图标字节时会 302 到该地址，卡片另有首字母兜底，不会出现空白图标。

## 接口速览

- `GET /api/bootstrap` — 一次性拉取站点设置、用户偏好、分组、收藏（匿名仅公开站点收藏）
- `PUT /api/me` — `template` / `locale` / `theme` / `default_scope` / `search_include_site`
- `GET /api/u/{username}` — 公开收藏夹
- `POST /api/bookmarks`、`PUT|DELETE /api/bookmarks/{id}`
- `POST /api/bookmarks/{id}/save` — 登录后把公共导航里的条目一键收藏（创建实时软链接，按规范化 URL 幂等，可带 `{"group":"收藏夹"}` 或 `{"group_ids":[…]}`）
- `POST /api/bookmarks/{id}/check|/refresh`
- `GET /go/{id}` — 解析软链接到源条目，记录点击后跳转
- `POST /api/groups/{id}/mount` — 把分组合并到指定范围（公开/自己的分组，站点分组需管理员），可带 `target_scope` / `parent_id` / `name` 别名；只投影 `is_public=1` 的条目
- `POST /api/groups/{id}/detach` — 取消挂载，保留继承来的名称与图标
- `GET|PUT /api/layout` — 拖放布局读写（`scope=site|mine`）
- `GET /api/stats`、`GET /api/audit`、`GET /api/tasks`
- `POST /api/tasks/run`、`GET|PUT /api/admin/settings`
- `GET|POST /api/admin/users`、`PUT|DELETE /api/admin/users/{id}`、`GET /api/admin/users/{id}/identities`、`DELETE /api/admin/users/{id}/identities/{provider}/{subject}`
- `POST /api/admin/oauth/test` — 实时解析 issuer 的 discovery 文档（跳过缓存），返回端点与耗时（不改变启用状态）
- `POST /api/admin/oauth/link` — 保存配置并验证 discovery，成功才启用 SSO 登录（`oauth_enabled=1`）
- `POST /api/admin/oauth/unlink` — 停用 SSO 登录但保留配置（`oauth_enabled=0`）
- `GET /api/admin/oidc/provider` — 内置 IdP 端点清单 + 客户端列表 + 已绑定用户数
- `GET|POST /api/tokens`、`GET|POST /api/oidc/clients`、`DELETE /api/oidc/clients/{id}`
- `POST /api/mcp/webhook` — JSON-RPC 2.0，方法见 `GET /api/ai/prompt`
- `/.well-known/openid-configuration`、`/oauth/{authorize,token,userinfo,jwks,logout}`
- `/auth/social/wimotek`、`/auth/callback`、`/logout`（SLO）、`/api/oauth/wimotek/{status,bind,register}`

Agent 接入：创建 API Token 后用 `Authorization: Bearer nav_xxx` 调用 MCP webhook；提示词见 `docs/AI_PROMPT.md`。

## 安全隔离

- 生产镜像非 root（uid 1000），`/data` 可写、`/certs` 只读；证书私钥需对 uid 1000 可读（`chmod 640` + `chown :1000` 或临时 `644`）。
- 写操作从数据库读取真实 owner 再鉴权；公开页面只返回公开记录。
- 元数据/图标抓取与链接探测仅允许 http/https，屏蔽云元数据地址。

详细设计见 `docs/ARCHITECTURE.md`。
