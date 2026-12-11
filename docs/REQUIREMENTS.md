# Nav 需求与交付基线（备查）

> 本文件保存项目的**最初需求提示词原文**，以及此后每一次需求变更、补充与偏离记录。
> 修改实现前先读这里，避免「上一轮做过的东西下一轮又没了」。

- 项目：`nav` —— 面向中小企业的轻量商用导航系统
- 技术栈：Go 单二进制（`go:embed` React/TS/Tailwind）+ SQLite3/MySQL 双模 + Redis 自动回退
- 当前版本基线：2026-12-09（上次全量核对 2026-12-08）

---

## 一、最初需求提示词（原文，未删改）

````markdown
# 角色与任务
你是一位资深的系统架构师与全栈工程师。请设计实现一个专业 商用 轻量级、性能优秀 适合中小企业使用的导航系统(项目名:nav).  系统要求有弹性 可扩展性强.
深入学习 . gethomepage/homepage     Lissy93/dashy  homarr-labs/homarr   Heimdall  WebStackPage / WebStack-Hugo  liuzi6612/nav
需求功能:
-**用户管理(可禁用户注册), 用户权限设置
-**用户级别, 免费用户 99个起.  权限隔离
-**首页导航, 目标能让用户愿意设置为首页  内容可以定制.  公用导航可以由管理员和AI管理.   但要和管理员自己的导航区分开来.
-**/[用户名] 访问该用户公开收藏夹. 登录后 才显示全部收藏夹.  后台可以设置收藏地址是否公开. 默认公开.
-**收藏支持无级分组, 一个收藏网页 支持添加到多个分组
-**统计分析 通过geoip记录来源地区 点击次数  来源  有利于分析数据
-**收藏网页自动下载相关信息. icon如果没有下载成功 自动生成.
-**可以检查收藏网址的有效性,   发送标准浏览器请求头的 GET 探测（收到响应头后立即关闭响应体流，仅在 405/501 时回退 HEAD）、重定向链内自动携带同域名 Cookie，并对 CDN 偶发 502/503/504/520–526 或连接重置增加一次重试.  如果不能访问 显示出来.  忽略证书检查, 局域网地址检查.
-**提供多种主页模板, 供用户选择.
-**支持审计,滚动存储
-**计划任务
-**提供API和MCP webhook接口方便与agent对接 , 提供AI提示词.
-**可以选择或过滤  导出记录.  支持浏览器导出的数据导入.
-**集成wimotek/Oauth登录  https://auth.wimotek.com/api/ai/handoff/wmk_tmp_WBI_tt-8TnSWakRSblHH8rjfe_l5atZPWQ6fdEh5Xq4
1. **核心技术栈建议**：
- **后端**：Go（编译为单一静态二进制文件），内置 OIDC Provider 核心、社会化登录适配器、安装向导与 API。
- **前端**：React / Vue + TypeScript + Tailwind CSS（构建后通过 `go:embed` 嵌入后端二进制，实现单文件极简部署）。
- **SQLite3 & MySQL 双模数据库**： 并发与防互锁设计, 定期备份 ,保留最新的一定时间的备份.
- **Redis 加速与自动回退 SQL Cache**：
2.**现代化Web UI全屏设计**
-**全页面响应式/自适应**
-**支持亮色/暗色主题
-**多国语言设计.严格考虑跨语言排版问题
-**google字体要考虑国内网络问题
3. 首次运行安装向导（Setup Wizard）
- 首次启动检测到系统未初始化（`/data` 下无配置或数据库未初始化）时，自动进入网页版“首次安装向导”：
1. 选择数据库模式（SQLite3 或 MySQL）并支持一键连接测试。
2. 可选配置 Redis 缓存（支持跳过，跳过则自动使用 SQL Cache）。
3. 配置站点外部访问地址（Issuer URL）。
4. 创建超级管理员账号并完成初始化锁定（防止被二次重装）。
###
-**以生产环境为基, 创建你的模拟环境, 在模拟环境 增加一键登录 ,打包下载所有文件 等方便调试的功能.  方向不要搞错了.   生产环境严格隔离,保持纯净.
-**项目文件统一存于[项目名]目录 ,除github action文件.
-** dockerfile多阶段构建,非 root 用户运行,数据目录 `/data,  证书目录 `/certs:ro挂载（如 fullchain  prikey),注意权限处理.  如果为空或未挂载, 自签证书.
-** 创建Github action pulic_[项目名].yml 当项目文件有新接入器时, 自动构建多架构镜像, 同步推送到docker hub ${{ secrets.DOCKERHUB_USERNAME }}/[项目名] 和ghcr,  定义WORKING_DIR 增强脚本效率.
-防刷 防机器人. 使用cloudflare trustile
【交互提示规范（Toast）】
所有操作结果类提示消息（如保存成功、创建/更新/删除、锁定/解锁、测试发送、批量执行结果等）统一使用全局悬浮 Toast 弹出显示，禁止插入页面文档流中导致排版跳动：
1. 固定定位在视口右上角（移动端顶部居中，fixed + 高 z-index，pointer-events-none 容器），绝对不能影响原有页面布局（零 CLS 抖动）。
2. 按类型区分样式与图标（success / error / warning / info），支持深色/浅色主题；最多同时堆叠 4 条，短时间内重复消息自动去重刷新。
3. 自动关闭（成功/普通 3.5 秒、错误 5 秒），鼠标悬停时暂停倒计时，并提供手动关闭按钮。
4. 仅将「表单字段校验错误、登录/弹窗内提交报错」保留在表单或弹窗内部就近提示，其余页面级操作反馈全部走全局 Toast。
人体工程学输入框规范：
- 普通卡片表单输入框禁止无脑 100% 满宽横向拉伸！
- 严格应用黄金比例尺寸：`width: 70%; min-width: 260px; max-width: 500px;`（移动端小于 640px 自动切为 100%）；
- 仅在真正的居中弹出 Dialog 模态框中，输入框才允许 100% 满宽；
````

---

## 二、wimotek / OAuth 对接规范（摘自官方 Handoff Pack）

> Handoff Pack 为一次性链接：**读取不消耗令牌**，`POST .../theme` 成功（HTTP 200）后令牌立即作废。
> 客户端：`client_id = wimotek_1577b4b7f516`，Issuer：`https://auth.wimotek.com`。
> - 初始 handoff：`.../wmk_tmp_WBI_tt-8TnSWakRSblHH8rjfe_l5atZPWQ6fdEh5Xq4`（已过期）
> - 主题同步专用 handoff：`.../wmk_tmp_n-8UWWzWFWs_QtSUn_tKjMCeAIF-5-uDrDBQ5vNg5kk`
>   （2026-12-09 00:55 UTC 提交主题成功，令牌已永久作废）
> - 提交载荷存档：`docs/login-theme.json`

1. **后台只暴露 4 个可配置参数**，其余端点一律自动发现，不额外增加端点字段或登录模式开关：
   `OAUTH_ISSUER`、`OAUTH_CLIENT_ID`、`OAUTH_CLIENT_SECRET`（只写、永不下发浏览器）、`OAUTH_REDIRECT_URI`。
2. **强制 OIDC 自动发现**：拉取并缓存 `${OAUTH_ISSUER}/.well-known/openid-configuration`，解析
   `authorization_endpoint`、`token_endpoint`、`userinfo_endpoint`、`jwks_uri`、`end_session_endpoint`。
3. **登录入口**：保留本地账号密码表单，新增「使用统一身份登录」入口；未登录访问受保护路由跳本地登录页，
   `returnTo` 必须是校验过的相对路径（以 `/` 开头且不以 `//` 开头）。
4. **首次 OIDC 登录**（`user_oauth_identities(provider, provider_sub)` 唯一索引 + 10 分钟一次性 pending 缓存）：
   - 「允许新用户注册」开关**默认开启**：可绑定已有本地账号（校验密码）或注册新账号（邮箱重复 409，标准非管理员角色）。
   - 关闭时：只允许绑定已有账号，注册入口隐藏，后端注册接口返回 `403 registration_disabled`。
5. **用户管理**：展示已绑定身份并提供解绑；**最后一个登录方式不可解绑**（防锁死）。
6. **单点登出与强制重新认证**：`/logout` 先清本地会话再跳 `end_session_endpoint`；
   支持 `prompt=login` / `max_age=0`；`/login`、`/auth/callback`、`/logout` 一律 `Cache-Control: no-store`。
7. **登录页主题同步**（Handoff Task 1）：✅ 已于 2026-12-09 完成，见第四节。
   主题字段与 nav 主站设计令牌逐项对齐：`primaryColor=#4F46E5`（`--nav-brand`）、
   `backgroundColor=#F5F7FB`（`--nav-bg`）、`cardColor=#FFFFFF`（`--nav-panel`）、
   `textColor=#0F172A`（`--nav-ink`）、`borderRadius=rounded`（`--nav-radius:16px`）、
   `surfaceMode=auto`（主站支持亮/暗）、`oauthIdpOnly=false`（保留本地密码表单）。

> **显示条件勘误（重要）**：登录页是否出现「统一身份登录」按钮，取决于
> `OAuthIssuer != "" && OAuthClientID != ""`（`auth.reloadSocial` / `wimotekOAuth` 同条件），
> **与 `client_secret` 无关**。`client_secret` 只影响 token 交换（`wimotekOAuth` 中有值才带上），
> 因此留空时按 **PKCE S256 公共客户端**运行；若 IdP 侧登记的是机密客户端，必须填写才能换到 token。
> 模拟环境 4 项均未配置，故按钮不出现。此前记录的「因缺 secret 才不显示」说法不准确，以此处为准。

---

## 三、当前实现对照（2026-12-09 基线）

| 需求 | 状态 | 落点 |
| --- | --- | --- |
| 用户管理 / 禁注册 / 权限设置 | 已实现 | `/api/admin/users`（列表/创建/更新/删除）、`allow_register` 开关 |
| 用户等级 + 权限隔离 | 已实现 | `internal/model/limits.go`、`quotaCheck`、`/api/me` 返回 `tier/usage` |
| 免费用户 99 上限 | 已实现 | `NAV_MAX_FREE_USERS`，注册与后台展示 |
| 首页导航 / 公共与个人隔离 | 已实现 | `user_id=0` 为公共内容，`mayWrite` 校验归属 |
| `/u/{username}` 公开收藏夹 | 已实现 | `GET /api/u/{username}`，`is_public` + 登录后可见全部 |
| 无级分组 / 多分组 | 已实现 | `groups.parent_id`、`bookmark_groups` |
| 统计分析（geoip/来源/点击） | 已实现 | `clicks` + `/api/stats` + 后台「统计分析」 |
| 元数据与图标兜底 | 已实现 | `internal/meta`、`/icon/{id}`、首字母兜底 |
| 链接有效性探测（GET→HEAD 回退、Cookie、重试） | 已实现 | `internal/health` |
| 多种主页模板 | 已实现 | 7 种模板，个人偏好中切换 |
| 审计滚动存储 | 已实现 | `audit_logs` + `NAV_AUDIT_RETENTION` |
| 计划任务 | 已实现 | `internal/sched` + 后台「计划任务」 |
| API / MCP webhook / AI 提示词 | 已实现 | `/api/mcp/webhook`、`/api/ai/prompt`、`docs/AI_PROMPT.md` |
| 导入导出（可过滤） | 已实现 | `/api/admin/export`、`/api/admin/import` |
| wimotek SSO（OIDC + PKCE S256） | 已实现 | `internal/auth/wimotek.go` + 后台「统一登录」 |
| 托管登录页主题同步 | 已实现（2026-12-09 提交） | `POST .../theme`，载荷 `docs/login-theme.json` |
| 单文件部署 / 多阶段 Docker / CI | 已实现 | `Dockerfile`、`.github/workflows/publish_nav.yml` |

### 等级配额（2026-12-08 确立）

| 等级 | 收藏上限 | 分组上限 | API 令牌 | 说明 |
| --- | --- | --- | --- | --- |
| `free` | 200 | 20 | 2 | 默认等级，注册即得 |
| `pro` | 2000 | 100 | 10 | 后台一键升级 |
| `enterprise` | 不限 | 不限 | 不限 | 0 表示无上限 |
| `staff`（owner/admin） | 不限 | 不限 | 不限 | 管理公共内容，不受个人配额限制 |

- 配额只统计**个人内容**（`user_id = 账号`），公共导航（`user_id = 0`）不计入。
- 超限返回 `403` + `{"code":"quota_exceeded","field":"bookmarks","limit":200,"used":200}`，前端 Toast 直接展示。
- **降级不删数据**：只拦截新增，已有内容保留。

### 账号状态（2026-12-08 修正）

`status != active` 的账号：登录返回 `403 account disabled`；已签发会话与 API 令牌在下一次请求即失效
（`auth.Middleware` 校验 `IsActive`）。后台改状态或重置密码会清空该账号全部会话。

---

## 四、变更记录

### 2026-12-09 · 托管登录页主题同步 + 通用 OAuth 开放重定向修复

**背景**：用户确认执行 Handoff Task 1（一次性令牌），并要求清完剩余待办。
新令牌有效期至 `2026-12-09T01:18:13Z`，提交后即作废，只有一次机会。

**变更**：

1. 从 `web/src/index.css` 提取设计令牌，生成并提交主题 JSON（`docs/login-theme.json`）。
   服务端返回 `HTTP 200 / ok:true / burned:true`，回显主题与载荷完全一致。
   **未重新设计品牌**：一次性机会，采用「快照 + 逐字段核对主站」的保守同步策略，
   仅把 `backgroundColor` 由 `#F8FAFC` 精确对齐到主站 `#F5F7FB`；Hero 文案、品牌标题沿用官方快照，
   避免臆造品牌内容或注入未经验证的 `customCss`。
2. 修复 `internal/auth/auth.go` 通用 `/auth/social/{name}` 分支的**开放重定向**：
   `redirect` query 原先只判空就写入 `nav_oauth_redirect` cookie 并用于最终 302，
   可构造 `//evil.example` 把登录成功后的用户带离本站。现统一复用 `validReturnTo`
   （wimotek 分支早已使用），并在回调侧对 cookie 值二次校验（纵深防御）。
3. 新增回归测试 `TestSocialHandlerRejectsOpenRedirect`（真实 `httptest` 打 `socialHandler`，
   断言恶意 redirect 被洗成 `/`），并扩充 `TestValidReturnTo` 边界用例。

**Task 2 全量核查结论（全部已落地）**：4 参数后台、discovery 自动发现、本地密码表单保留 +
SSO 按钮、`next`/`redirect` 相对路径校验、`prompt=login`/`max_age=0`、10 分钟 pending 缓存 +
绑定/注册分支、`oauth_allow_signup` 默认 `1`、注册关闭时 `403 registration_disabled`、
解绑最后一个登录方式锁、SLO `post_logout_redirect_uri`、`/login` `/logout` `/auth/`
`/api/auth/` `/api/oauth/` 统一 `Cache-Control: no-store`。

**验证**：`go test -count=1 ./...` 全过、`go vet ./...` 与 `go vet -tags sim ./...` 全过、
双 tag 重建二进制、模拟环境重启后单进程监听 `18480/18443`，
`/api/bootstrap` 的 `providers` 为空（未制造必然失败的 SSO 按钮）。

### 2026-12-08 · 后台用户管理 + 统一登录回归

**问题**：后台只有「用户列表 + 编辑邮箱/角色/级别」，无法禁用、无法重置密码、无法删除；
OIDC 客户端页面在早前版本被移除（README 甚至写明「管理后台不再提供 OIDC 客户端页面」），
统一身份配置埋在「站点设置」长表单底部，看起来像功能被删了。等级只存不用，没有任何配额。

**变更**：

1. 新增等级配额模型与强制点（`model.Tier`、`data.Usage`、`api.quotaCheck`）：收藏/分组/令牌三处创建与「收藏到我的收藏夹」均校验。
2. 后台用户管理补全：用量列（`已用 / 上限`）、状态开关（即时生效）、重置密码（留空不改，改则踢下线）、
   删除账号（级联清理收藏/分组/令牌/会话/身份，审计保留）。
3. 自锁保护：不能禁用/降级/删除自己；不能改 owner 角色；不能禁用或删除最后一个 active owner。
4. 新增后台「统一登录」分区：4 参数表单、**检测连接**（实时 discovery，显示端点与耗时）、
   回调地址一键填入/复制、SSO 注册开关、已绑定用户数。
5. 恢复「内置 OIDC 提供者」区块：issuer/discovery/authorize/token/userinfo/jwks/logout 端点可复制，
   客户端列表可新增/删除（`DELETE /api/oidc/clients/{id}` 新增）。
6. 参数校验：`oauth_issuer` 必须绝对 https（localhost 允许 http），`oauth_redirect_uri` 必须以 `/auth/callback` 结尾。
7. 设置页移除重复的 OAuth 字段，避免两处维护同一份配置。

**接口新增**：`DELETE /api/admin/users/{id}`、`POST /api/admin/oauth/test`、
`GET /api/admin/oidc/provider`、`DELETE /api/oidc/clients/{id}`；
`GET /api/admin/users` 增加 `usage`、`tiers`、`me`；`GET /api/me` 增加 `tier`、`usage`。

### 2026-12-08 · 首页改版与公共导航导入（摘要）

- 导入 nav3.cn：`seed/nav3-public.json`（11 类 / 74 分组 / 1948 站点）+ `cmd/navimport`。
- 首页改「分类侧栏 + 密集卡片网格」，模板切换移入个人偏好，卡片底部常驻工具条，登录后可一键收藏公共站点。
- 后台新增 `POST /api/bookmarks/{id}/save`（幂等：规范化 URL）。

---

## 五、待办 / 尚未落地

1. ~~**登录页主题同步**~~ → ✅ **已完成**（见第四节 2026-12-09）。令牌已作废；
   如需再次修改托管登录页主题，须向 wimotek 申请新的 handoff 链接。

2. **SSO 实盘联调**（阻塞在部署环境，非代码问题）
   - 前置：在 wimotek 侧登记回调地址 `https://{公网域名}/auth/callback`，并取得 `OAUTH_CLIENT_SECRET`。
   - 后台「统一登录」填 4 项：`OAUTH_ISSUER=https://auth.wimotek.com`、
     `OAUTH_CLIENT_ID=wimotek_1577b4b7f516`、`OAUTH_CLIENT_SECRET=<真实密钥>`、
     `OAUTH_REDIRECT_URI=https://{公网域名}/auth/callback`。
   - 点「检测连接」应返回 200 + 各端点 + 耗时（模拟环境实测 discovery ≈332ms）。
   - 端到端验收：新浏览器首次 SSO → 出现「绑定已有账号 / 注册新账号」弹窗；关闭「允许新用户注册」后
     注册入口消失且 `/api/oauth/wimotek/register` 返回 403；「切换账号」带 `prompt=login`；
     退出登录应跳 IdP `end_session_endpoint`。
   - 模拟环境**故意不预填** issuer / client_id：一旦预填，登录页就会出现按钮，但回调地址未在 IdP
     登记且密钥为空，会产生一个点了必然失败的入口。

3. **MySQL 并发压测**（阻塞在无 MySQL 实例；代码层事实已核查）
   - `data.Open` MySQL 分支：`SetMaxOpenConns(24)` / `SetMaxIdleConns(8)` / `SetConnMaxLifetime(30m)`；
     **当前没有 1213 死锁 / 1205 锁等待超时的重试封装**（SQLite 侧靠
     `busy_timeout(10000)` + 单写连接规避）。
   - 可执行步骤：起 `mysql:8` 容器 → `NAV_DB_MODE=mysql NAV_MYSQL_DSN='root:...@tcp(127.0.0.1:3306)/nav?parseTime=true'
     ./bin/nav.exe` → 用 `hey`/`wrk` 对 `POST /api/bookmarks`、`POST /api/groups` 并发 50×200，
     观察 `SQLSTATE 40001 / 1213` 比例与 P99 延迟。
   - 若出现死锁，再决定是否在 `data` 层加带抖动的有限重试；**不要在未压测前盲改数据层**。

4. **模板与配额联动**（建议不启用）
   - 原始需求是「提供多种主页模板，供用户选择」，未要求按等级限制模板数；
     加限制会削弱免费用户体验且无需求依据，故保持 7 种模板对所有等级开放。
   - 扩展点已留：如需启用，在 `model.Tier` 增加 `Templates int` 并在 `PUT /api/me`
     校验 `template` 即可，无需改数据结构。

---

## 六、开发约束速查

- 前端改动后必须 `npm run build` 再重建二进制（前端经 `go:embed` 编入）。
- 生产二进制严禁包含 `/__sim/*` 与明文调试端口（`-tags sim` + `NAV_SIM=1` 双重开关）。
- 页面级反馈一律走全局 Toast；仅字段校验错误留在表单内。
- 表单输入框：`width:70%; min-width:260px; max-width:500px`，≤640px 时 100%；仅 Dialog 内允许满宽。
- 数据隔离：公共内容 `user_id = 0`，写操作必须过 `mayWrite`；新接口先问「这条数据属于谁」。
- 所有 auth 跳转参数（`next` / `redirect`）必须过 `validReturnTo`，禁止直接拼进 302。
- `/login`、`/logout`、`/auth/`、`/api/auth/`、`/api/oauth/` 一律 `Cache-Control: no-store`
  （`server.securityHeaders` 统一处理）。
