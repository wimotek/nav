# Nav 架构说明

## 定位

借鉴 `gethomepage/homepage` 的极简信息密度、`Lissy93/dashy` 的浏览器内编辑、`Homarr` 的拖拽式布局理念、`Heimdall` 的低门槛以及 `WebStack-Hugo` 的静态首屏速度，但把多用户、权限隔离、审计和 Agent 接口做成一等公民。目标不是"家庭实验室玩具"，而是中小企业可以直接设为浏览器首页的入口系统。

## 进程与部署边界

```
┌────────────────────────── single static binary ───────────────────────────┐
│ Go HTTP/TLS server                                                        │
│  ├─ SPA (go:embed web/dist) + /icon/:id + /go/:id                         │
│  ├─ built-in OIDC Provider (discovery/authorize/token/userinfo/jwks)       │
│  ├─ wimotek SSO adapter (OIDC discovery + PKCE S256 + SLO + JIT binding)   │
│  ├─ social adapters (github / oidc / oauth2)                               │
│  ├─ REST API + MCP JSON-RPC webhook                                        │
│  ├─ scheduler (health / meta / cleanup / backup)                           │
│  └─ data layer: SQLite(modernc, pure Go) | MySQL, Redis→SQL cache fallback  │
└─────────────────────────────────────────────────────────────────────────────┘
        │                    │
     /data                /certs:ro
  nav.db, oidc.key,     fullchain.pem
  GeoLite2-City.mmdb,   privkey.pem
  backups/, certs/      (缺失则自动生成自签)
```

- 生产镜像 `Dockerfile`，只编译复制生产 `nav`，不含 `/__sim/*` 路由（build tag 彻底剔除），由 `docker-compose.yml` 运行。
- 调试镜像 `Dockerfile.sim`，使用 `-tags sim`，额外提供 `/__sim/login`、`/__sim/seed`、`/__sim/download`，由 `docker-compose.sim.yml` 运行。
- 两种环境使用完全分离的 Dockerfile、Compose 文件与 volume（`nav-data` / `nav-sim-data`），生产环境严格隔离保持纯净。

## 数据模型要点

| 表 | 作用 |
| --- | --- |
| `users` | `role`(owner/admin/user) 与 `level`(free/pro/enterprise) 分离，free 上限 99 且可配；`default_scope`(mine/site) 与 `search_include_site` 保存账号级首页偏好，由 `Migrate()` 幂等补列，旧库自动升级 |
| `groups` | `user_id=0` 表示站点公共导航；`parent_id` 支持无级分组 |
| `bookmarks` | 每条记录属于一个 owner；`is_public` 默认为 1 |
| `bookmark_groups` | 多对多，同一收藏可进入多个分组 |
| `clicks` / `audit_logs` | 滚动保留，计划任务按天数清理 |
| `sessions` / `oauth_accounts` / `user_oauth_identities` / `oauth_codes` / `oidc_clients` | 本地会话、外部身份绑定、社会化登录与内置 OIDC Provider |
| `settings` | 安装锁定与站点配置；`home_layout:{scope}:{uid}` 保存拖放布局 JSON |
| `cache_store` | Redis 不可用时的自动回退缓存 |

权限隔离：所有写操作先从存储读取真实 owner 再校验，避免客户端伪造 `user_id`；`/api/u/:username` 仅返回 `is_public=1` 的记录（本人/管理员除外）。`/api/bootstrap` 对匿名请求走 `ListSitePublicBookmarks()`（`user_id=0 AND is_public=1`），登录后返回站点导航 + 本人收藏；偏好写入只经 `PUT /api/me` → `UpdatePreferences()`，管理员的用户资料更新不触碰偏好列。

## 链接探测 (`internal/health`)

1. 标准浏览器请求头 GET，读响应头后立即 `Body.Close()`。
2. 405/501 才回退 HEAD。
3. 手工跟随重定向：收集 `Set-Cookie`，仅在 `SameDomain` 时带给下一跳（防跨域泄漏）。
4. 502/503/504/520–526 与连接重置各重试一次。
5. `InsecureSkipVerify=true` 支持自签证书；识别私网/局域网目标，169.254.169.254 永远拒绝。

## 缓存与数据库并发

- SQLite: `modernc.org/sqlite` 纯 Go 无 cgo；WAL + busy_timeout 10s + 单写连接，规避互锁。
- MySQL: 连接池 24 / 空闲 8 / 生命周期 30min；SQL 语句通过统一 `upsert` 助手兼容两种方言。
- Redis 启动与运行时失败都会自动降级到 SQL 缓存，导航页不会因为缓存故障而 500。

## 前端规范

- Toast：固定视口右上角（移动端顶部居中），`pointer-events-none` 容器 + `z-[9999]`，最多 4 条，同文案去重并刷新计时，成功/普通 3.5s、错误 5s，悬停暂停，可手动关闭。只有表单字段校验与弹窗内提交错误留在文档流内。
- 输入框：`width:70%; min-width:260px; max-width:500px`，<640px 自动 100%；只有 `.nav-dialog` 模态框内才允许 100%。
- 字体：不请求 Google Fonts，使用系统字体栈（含 PingFang SC / Microsoft YaHei / Noto Sans CJK SC），避免国内网络阻塞；排版使用逻辑属性与 `line-height:1.6` 适配中英日混排。
- 六种模板通过 `.tpl-*` 控制密度与圆角；第七种 `canvas` 是 Homarr 式 12 列自由画布：Pointer Events 统一鼠标/触摸，拖拽与缩放后做碰撞避让，`PUT /api/layout` 持久化，`GET /api/layout?scope=mine&user=` 供公开页只读渲染；移动端自动退化为纵向列表。
- 首页只渲染一个范围：匿名固定 `site`，登录默认按 `user.default_scope`（`mine`），范围按钮可临时切换；保存偏好后立即生效，普通数据刷新不覆盖本次手动切换。搜索模式改为两段独立结果区——「我的收藏」在上、「公共导航」在下（由 `search_include_site` 开关控制），避免把两类结果混在一张网格里。
- 管理后台不提供 OIDC 客户端页面：内置 Provider 仍通过 `POST /api/oidc/clients` 供 Agent/外部系统注册，属于集成接口而非日常运维操作。

## 参考项目对照

| 项目 | 借鉴点 | Nav 的取舍 |
| --- | --- | --- |
| gethomepage/homepage | 卡片密度、状态提示 | 不依赖 YAML，改为数据库 + Web 编辑 |
| Lissy93/dashy | 浏览器内配置、主题 | 增加多用户与权限隔离 |
| Homarr | 拖放式卡片布局 | `canvas` 模板实现 12 列拖拽/缩放/持久布局，其他模板保留轻量网格 |
| Heimdall | 低门槛、图标预设 | 自动抓取 + SVG 生成兜底 |
| WebStack-Hugo / liuzi6612/nav | 首屏轻快、分类导航 | 保持单二进制与极小运行时 |

## wimotek/Oauth 对接要点

源仓库实际位于 `wimotek/chromium` 的 `Oauth/` 目录（不再是独立的 `wimotek/Oauth` 仓库）。Nav 只暴露四项配置：`OAUTH_ISSUER`、`OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET`、`OAUTH_REDIRECT_URI`；其余端点全部来自 `/.well-known/openid-configuration`（带 10 分钟缓存）。流程为 Authorization Code + PKCE S256，ID Token 用 JWKS (RS256) 验签并校验 iss/aud/exp，再与 UserInfo 合并得到可信 profile。首次登录的 profile 只在服务端保存 10 分钟，用户选择绑定已有本地账号（密码校验）或注册（可禁用，禁用时后端返回 `registration_disabled`）；`user_oauth_identities` 唯一索引避免重复绑定，`/logout` 先清本地会话再跳 `end_session_endpoint` 完成 SLO。所有认证路径带 `Cache-Control: no-store, no-cache, must-revalidate, private`。
