//go:build sim

package sim

import (
	"net/http"
	"os"
	"strconv"
	"strings"
)

// panelHTML is a self-contained debug console. It deliberately avoids any
// external asset so it works offline and inside an embedded preview frame.
const panelHTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nav · 模拟环境</title>
<style>
:root{--bg:#f4f6fb;--fg:#0f172a;--muted:#64748b;--card:#fff;--line:#e2e8f0;--accent:#4f46e5;--chip:#eef2ff;--warn:#d97706;--ok:#059669}
@media (prefers-color-scheme:dark){:root{--bg:#0b1120;--fg:#e2e8f0;--muted:#94a3b8;--card:#111a2e;--line:#1e293b;--accent:#818cf8;--chip:#1e1b4b;--warn:#fbbf24;--ok:#34d399}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:940px;margin:0 auto;padding:36px 20px 64px}
header{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.logo{width:44px;height:44px;border-radius:13px;background:var(--accent);color:#fff;display:grid;place-items:center;font-weight:800;font-size:21px}
h1{font-size:22px;margin:0;letter-spacing:-.02em}
.badge{font-size:11px;letter-spacing:.1em;text-transform:uppercase;padding:4px 10px;border-radius:999px;background:var(--chip);color:var(--accent);font-weight:700}
.sub{color:var(--muted);margin:12px 0 26px;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:22px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 18px}
.stat b{display:block;font-size:23px;line-height:1.35}
.stat span{color:var(--muted);font-size:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px;margin-bottom:16px}
h2{font-size:15px;margin:0 0 6px}
.desc{color:var(--muted);font-size:12.5px;margin:0 0 16px}
.btnrow{display:flex;gap:10px;flex-wrap:wrap}
a.btn,button.btn{display:inline-flex;align-items:center;gap:8px;padding:10px 16px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--fg);text-decoration:none;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit}
a.primary,button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
a.btn:hover,button.btn:hover{filter:brightness(1.08)}
.links{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:9px}
.links a{padding:11px 13px;border:1px solid var(--line);border-radius:10px;text-decoration:none;color:var(--fg);font-size:13px;font-weight:600}
.links a:hover{border-color:var(--accent)}
.links small{display:block;color:var(--muted);font-weight:400;margin-top:2px}
code{background:var(--chip);padding:2px 6px;border-radius:6px;font-size:12px}
.notice{border-left:3px solid var(--warn);padding:10px 14px;background:var(--chip);border-radius:0 10px 10px 0;font-size:12.5px;color:var(--muted)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok);margin-right:6px}
#toast{position:fixed;right:18px;top:18px;z-index:99;max-width:340px;padding:10px 14px;border-radius:10px;background:var(--fg);color:var(--bg);font-size:13px;opacity:0;transition:opacity .2s;pointer-events:none;box-shadow:0 8px 28px rgba(0,0,0,.18)}
@media(max-width:640px){.wrap{padding:24px 14px 48px}#toast{left:14px;right:14px;top:12px;text-align:center}}
</style></head><body>
<div class="wrap">
<header><div class="logo">N</div><div><h1>Nav 模拟环境</h1></div><span class="badge">Simulation</span></header>
<p class="sub">调试专用控制台 · 仅在 <code>-tags sim</code> 且 <code>NAV_SIM=1</code> 的构建中存在，生产二进制不含这些路由。</p>

<div class="grid">
  <div class="stat"><b>{{INSTALLED}}</b><span>安装状态</span></div>
  <div class="stat"><b>{{DBMODE}}</b><span>数据库模式</span></div>
  <div class="stat"><b>{{USERS}}</b><span>用户数</span></div>
  <div class="stat"><b>{{BOOKMARKS}}</b><span>收藏数</span></div>
</div>

<div class="card">
  <h2>一键进入</h2>
  <p class="desc">点击后直接写入会话 Cookie 并跳转首页，无需输入密码。演示账号：<code>admin</code> / <code>SimPass12345</code>，另一个账号 <code>demo</code> / <code>DemoPass12345</code> 用于验证权限隔离。</p>
  <div class="btnrow">
    <a class="btn primary" href="/__sim/login?user=admin">以管理员身份进入首页 →</a>
    <a class="btn" href="/__sim/login?user=demo">以演示用户身份进入</a>
    <a class="btn" href="/">匿名访问首页</a>
  </div>
</div>

<div class="card">
  <h2>快捷动作</h2>
  <p class="desc">以下动作需要先一键登录（同一浏览器会话内有效）。</p>
  <div class="btnrow">
    <button class="btn primary" onclick="switchLayout('canvas','已启用拖放布局，正在进入首页…')">启用 Homarr 式拖放布局</button>
    <button class="btn" onclick="switchLayout('grid','已恢复网格模板')">恢复网格模板</button>
    <button class="btn" onclick="act('/__sim/seed','POST',null,'已追加示例数据（可重复执行）')">注入示例数据</button>
    <a class="btn" href="/__sim/download">打包下载全部源码</a>
  </div>
</div>

<div class="card">
  <h2>页面与接口</h2>
  <div class="links">
    <a href="/">首页 / 站点导航<small>公共导航、模板、搜索</small></a>
    <a href="/admin">管理后台<small>用户、设置、统计、OIDC、SSO</small></a>
    <a href="/demo">/demo 公开收藏夹<small>未登录仅见公开项</small></a>
    <a href="/login">登录页<small>本地账号 / 社会化登录</small></a>
    <a href="/api/health">/api/health<small>健康检查</small></a>
    <a href="/api/bootstrap">/api/bootstrap<small>前端聚合数据</small></a>
    <a href="/api/ai/prompt">/api/ai/prompt<small>Agent 提示词</small></a>
    <a href="/__sim/info">/__sim/info<small>模拟环境状态</small></a>
  </div>
</div>

<div class="card">
  <p class="notice"><span class="dot"></span>数据与证书目录：<code>{{DATADIR}}</code>；源码目录：<code>{{SOURCEDIR}}</code>。<b>生产环境严格隔离</b>：<code>bin/nav</code>（无 sim 标签）访问 <code>/__sim/*</code> 一律返回 404，也不会开放明文调试端口。</p>
</div>
</div>
<div id="toast" role="status" aria-live="polite"></div>
<script>
function flash(m){var t=document.getElementById('toast');t.textContent=m;t.style.opacity=1;clearTimeout(window._navTimer);window._navTimer=setTimeout(function(){t.style.opacity=0},3200)}
function act(url,method,body,msg){
  fetch(url,{method:method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,credentials:'include'})
    .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);flash(msg);return r})
    .catch(function(e){flash('操作失败：'+e.message+'（请先一键登录）')});
}
function switchLayout(name,msg){
  fetch('/api/me',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({template:name}),credentials:'include'})
    .then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);flash(msg);setTimeout(function(){location.href='/'},900)})
    .catch(function(e){flash('切换失败：'+e.message+'（请先一键登录）')});
}
</script>
</body></html>`

// panelHandler renders the debug console with live counts from the database.
func panelHandler(d Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		users, _ := d.DB.ListUsers()
		var bookmarks int
		_ = d.DB.QueryRow("SELECT COUNT(*) FROM bookmarks").Scan(&bookmarks)
		installed := "未安装"
		if d.DB.Settings().Installed {
			installed = "已安装"
		}
		source := os.Getenv("NAV_SOURCE_DIR")
		if source == "" {
			source = "."
		}
		html := strings.NewReplacer(
			"{{INSTALLED}}", installed,
			"{{DBMODE}}", strings.ToUpper(d.DB.Mode),
			"{{USERS}}", strconv.Itoa(len(users)),
			"{{BOOKMARKS}}", strconv.Itoa(bookmarks),
			"{{DATADIR}}", d.Cfg.DataDir,
			"{{SOURCEDIR}}", source,
		).Replace(panelHTML)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(html))
	}
}
