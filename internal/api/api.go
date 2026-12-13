// Package api exposes the REST API, the MCP webhook and agent-facing prompts.
package api

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"nav/internal/auth"
	"nav/internal/cache"
	"nav/internal/config"
	"nav/internal/data"
	"nav/internal/geo"
	"nav/internal/health"
	"nav/internal/meta"
	"nav/internal/model"
	"nav/internal/sched"
	"nav/internal/util"
)

type API struct {
	cfg   config.Config
	db    *data.DB
	cache *cache.Cache
	auth  *auth.Manager
	geo   *geo.Geo
	sched *sched.Runner
}

func New(cfg config.Config, db *data.DB, c *cache.Cache, a *auth.Manager, g *geo.Geo, s *sched.Runner) *API {
	// Hydrate the runtime plan catalogue from a previous save. Validation is
	// defensive: a corrupt value is ignored and defaults stay in effect.
	_ = model.SetTiersFromJSON(db.Setting("tiers"))
	return &API{cfg: cfg, db: db, cache: c, auth: a, geo: g, sched: s}
}

func (a *API) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", a.health)
	mux.HandleFunc("GET /api/bootstrap", a.bootstrap)
	mux.HandleFunc("POST /api/auth/login", a.login)
	mux.HandleFunc("POST /api/auth/register", a.register)
	mux.HandleFunc("POST /api/auth/logout", a.logout)
	mux.HandleFunc("GET /api/me", a.me)
	mux.HandleFunc("PUT /api/me", a.updateMe)
	mux.HandleFunc("GET /api/u/{username}", a.publicProfile)

	mux.HandleFunc("GET /api/groups", a.listGroups)
	mux.HandleFunc("POST /api/groups", a.createGroup)
	mux.HandleFunc("PUT /api/groups/{id}", a.updateGroup)
	mux.HandleFunc("DELETE /api/groups/{id}", a.deleteGroup)
	mux.HandleFunc("POST /api/groups/{id}/mount", a.mountGroup)
	mux.HandleFunc("POST /api/groups/{id}/detach", a.detachGroup)

	mux.HandleFunc("GET /api/bookmarks", a.listBookmarks)
	mux.HandleFunc("POST /api/bookmarks", a.createBookmark)
	mux.HandleFunc("PUT /api/bookmarks/{id}", a.updateBookmark)
	mux.HandleFunc("DELETE /api/bookmarks/{id}", a.deleteBookmark)
	mux.HandleFunc("POST /api/bookmarks/{id}/save", a.saveBookmark)
	mux.HandleFunc("POST /api/bookmarks/{id}/check", a.checkBookmark)
	mux.HandleFunc("POST /api/bookmarks/{id}/refresh", a.refreshBookmark)
	mux.HandleFunc("GET /go/{id}", a.goLink)

	mux.HandleFunc("GET /api/stats", a.stats)
	mux.HandleFunc("GET /api/audit", a.audit)
	mux.HandleFunc("GET /api/layout", a.getLayout)
	mux.HandleFunc("PUT /api/layout", a.setLayout)
	mux.HandleFunc("GET /api/tasks", a.tasks)
	mux.HandleFunc("POST /api/tasks/run", a.runTask)

	mux.HandleFunc("GET /api/admin/users", a.adminUsers)
	mux.HandleFunc("POST /api/admin/users", a.adminCreateUser)
	mux.HandleFunc("PUT /api/admin/users/{id}", a.adminUpdateUser)
	mux.HandleFunc("DELETE /api/admin/users/{id}", a.adminDeleteUser)
	mux.HandleFunc("GET /api/admin/users/{id}/identities", a.adminIdentities)
	mux.HandleFunc("DELETE /api/admin/users/{id}/identities/{provider}/{subject}", a.adminUnlinkIdentity)
	mux.HandleFunc("GET /api/admin/settings", a.adminGetSettings)
	mux.HandleFunc("PUT /api/admin/settings", a.adminSetSettings)
	mux.HandleFunc("POST /api/admin/oauth/test", a.adminOAuthTest)
	mux.HandleFunc("POST /api/admin/oauth/link", a.adminOAuthLink)
	mux.HandleFunc("POST /api/admin/oauth/unlink", a.adminOAuthUnlink)
	mux.HandleFunc("GET /api/admin/oidc/provider", a.adminOIDCProvider)
	mux.HandleFunc("GET /api/admin/export", a.export)
	mux.HandleFunc("POST /api/admin/import", a.importData)
	mux.HandleFunc("GET /api/tokens", a.listTokens)
	mux.HandleFunc("POST /api/tokens", a.createToken)
	mux.HandleFunc("DELETE /api/tokens/{id}", a.deleteToken)
	mux.HandleFunc("GET /api/oidc/clients", a.listClients)
	mux.HandleFunc("POST /api/oidc/clients", a.saveClient)
	mux.HandleFunc("DELETE /api/oidc/clients/{id}", a.deleteClient)

	mux.HandleFunc("POST /api/mcp/webhook", a.mcp)
	mux.HandleFunc("GET /api/ai/prompt", a.prompt)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]any{"error": err.Error()})
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 2<<20)).Decode(v)
}

func idParam(r *http.Request) int64 {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id
}

func currentUser(w http.ResponseWriter, r *http.Request) (model.User, bool) {
	u, ok := auth.UserFrom(r)
	if !ok {
		fail(w, 401, fmt.Errorf("authentication required"))
	}
	return u, ok
}

func adminOnly(w http.ResponseWriter, r *http.Request) (model.User, bool) {
	u, ok := currentUser(w, r)
	if !ok {
		return u, false
	}
	if !u.IsAdmin() {
		fail(w, 403, fmt.Errorf("administrator only"))
		return u, false
	}
	return u, true
}

func (a *API) mayWrite(u model.User, owner int64) bool {
	return u.IsAdmin() || u.ID == owner
}

// quotaExceeded answers with a machine readable 403 so the UI can explain the
// ceiling and the upgrade path instead of showing a bare "forbidden".
func quotaExceeded(w http.ResponseWriter, tier model.Tier, kind string, limit, used int) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusForbidden)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": fmt.Sprintf("%s limit reached: %d/%d on the %s plan", kind, used, limit, tier.Level),
		"code":  "quota_exceeded", "field": kind, "limit": limit, "used": used, "level": tier.Level,
	})
}

// quotaCheck enforces a tier cap before a create call. It returns false after
// writing the 403 when the account is already at its limit.
//
// Only content owned by the caller counts: creating public/site entries as an
// administrator (owner 0) is staff work and must not consume a personal quota.
func (a *API) quotaCheck(w http.ResponseWriter, u model.User, owner int64, kind string) bool {
	if owner != u.ID {
		return true
	}
	tier := u.Tier()
	limit := tier.Cap(kind)
	if limit <= 0 {
		return true
	}
	usage, err := a.db.Usage(u.ID)
	if err != nil {
		// A failed count must never block legitimate work; the next create will
		// simply re-check. Audit-worthy but not user-facing.
		return true
	}
	used := usage.Count(kind)
	if tier.Within(kind, used) {
		return true
	}
	quotaExceeded(w, tier, kind, limit, used)
	return false
}

func (a *API) health(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{
		"ok": true, "db": a.db.Mode, "cache": a.cache.Mode(),
		"geoip": a.geo.Loaded(), "time": util.Now(),
	})
}

func (a *API) bootstrap(w http.ResponseWriter, r *http.Request) {
	s := a.db.Settings()
	out := map[string]any{
		"settings": map[string]any{
			"site_name": s.SiteName, "issuer": s.Issuer, "allow_register": s.AllowRegister,
			"turnstile_site_key": s.TurnstileSite, "default_public": s.DefaultPublic,
		},
		"site_layout": a.readLayout("site", model.ScopeSite),
		"providers":   a.auth.SocialProviders(),
		"templates":   templates(),
		"locales":     []string{"zh-CN", "en-US", "ja-JP"},
		"oauth": map[string]any{
			"configured": s.OAuthEnabled && s.OAuthIssuer != "" && s.OAuthClientID != "",
			"linked":     s.OAuthEnabled,
			"issuer":     s.OAuthIssuer, "allow_signup": s.OAuthAllowSignup,
		},
	}
	if u, ok := auth.UserFrom(r); ok {
		out["user"] = u
		proj, err := a.db.ScopeProjection(u.ID, u.IsAdmin())
		if err == nil {
			out["groups"] = proj.Groups
			out["site_groups"] = proj.SiteGroups
			out["bookmarks"] = proj.Bookmarks
		}
		out["layout"] = a.readLayout("mine", u.ID)
		if u.IsAdmin() {
			all, _ := a.db.ListUsers()
			out["users"] = all
		}
	} else {
		// Anonymous home page: public site navigation only. Personal rows and
		// private site entries must never reach an unauthenticated response.
		proj, err := a.db.ScopeProjection(0, false)
		if err == nil {
			out["bookmarks"] = proj.Bookmarks
			out["site_groups"] = proj.SiteGroups
		}
	}
	writeJSON(w, 200, out)
}

func templates() []string {
	return []string{"grid", "cards", "compact", "magazine", "terminal", "focus", "canvas"}
}

func (a *API) me(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	usage, _ := a.db.Usage(u.ID)
	writeJSON(w, 200, map[string]any{
		"user": u, "providers": a.auth.SocialProviders(),
		"tier": u.Tier(), "usage": usage,
	})
}

func (a *API) updateMe(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var req struct {
		Template          string  `json:"template"`
		Locale            string  `json:"locale"`
		Theme             string  `json:"theme"`
		DefaultScope      *string `json:"default_scope"`
		SearchIncludeSite *bool   `json:"search_include_site"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if req.DefaultScope != nil && *req.DefaultScope != "mine" && *req.DefaultScope != "site" {
		fail(w, 400, fmt.Errorf("default_scope must be mine or site"))
		return
	}
	if req.Template != "" {
		u.Template = req.Template
	}
	if req.Locale != "" {
		u.Locale = req.Locale
	}
	if req.Theme != "" {
		u.Theme = req.Theme
	}
	if err := a.db.UpdateUser(&u); err != nil {
		fail(w, 500, err)
		return
	}
	// Pointers distinguish "field omitted" from an explicit false/empty value,
	// so a template-only PUT cannot silently reset the home preferences.
	if req.DefaultScope != nil || req.SearchIncludeSite != nil {
		scope := u.DefaultScope
		if req.DefaultScope != nil {
			scope = *req.DefaultScope
		}
		include := u.SearchIncludeSite
		if req.SearchIncludeSite != nil {
			include = *req.SearchIncludeSite
		}
		if err := a.db.UpdatePreferences(u.ID, scope, include); err != nil {
			fail(w, 500, err)
			return
		}
		u.DefaultScope, u.SearchIncludeSite = scope, include
		_ = a.db.Audit(u.Username, "preferences.update", scope, util.JSON(req), util.ClientIP(r))
	}
	writeJSON(w, 200, u)
}

type loginRequest struct {
	Username  string `json:"username"`
	Password  string `json:"password"`
	Turnstile string `json:"turnstile_token"`
}

func (a *API) login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if !a.auth.VerifyTurnstile(req.Turnstile, util.ClientIP(r)) {
		fail(w, 403, fmt.Errorf("bot check failed"))
		return
	}
	u, err := a.db.UserByUsername(strings.TrimSpace(req.Username))
	if err != nil {
		u, err = a.db.UserByEmail(strings.TrimSpace(req.Username))
	}
	if err != nil || !auth.CheckPassword(u.PasswordHash, req.Password) {
		fail(w, 401, fmt.Errorf("invalid username or password"))
		return
	}
	if !u.IsActive() {
		fail(w, 403, fmt.Errorf("account disabled"))
		return
	}
	if err := a.auth.Login(w, r, u); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "login.password", "", "", util.ClientIP(r))
	writeJSON(w, 200, map[string]any{"ok": true, "user": u})
}

func (a *API) register(w http.ResponseWriter, r *http.Request) {
	s := a.db.Settings()
	if !s.AllowRegister {
		fail(w, 403, fmt.Errorf("registration is disabled"))
		return
	}
	count, _ := a.db.CountUsers("free")
	if count >= a.cfg.MaxFreeUsers {
		fail(w, 403, fmt.Errorf("free user quota reached"))
		return
	}
	var req struct {
		Username  string `json:"username"`
		Email     string `json:"email"`
		Password  string `json:"password"`
		Turnstile string `json:"turnstile_token"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if !a.auth.VerifyTurnstile(req.Turnstile, util.ClientIP(r)) {
		fail(w, 403, fmt.Errorf("bot check failed"))
		return
	}
	if len(req.Password) < 10 || strings.TrimSpace(req.Username) == "" || strings.TrimSpace(req.Email) == "" {
		fail(w, 400, fmt.Errorf("password must be at least 10 characters"))
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		fail(w, 500, err)
		return
	}
	u := model.User{Username: req.Username, Email: req.Email, Role: "user", Level: "free", Status: "active", Template: "grid", Locale: "zh-CN", Theme: "system"}
	if err := a.db.CreateUser(&u, hash); err != nil {
		fail(w, 409, err)
		return
	}
	_ = a.db.Audit(u.Username, "user.register", "", "", util.ClientIP(r))
	if err := a.auth.Login(w, r, u); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "user": u})
}

func (a *API) logout(w http.ResponseWriter, r *http.Request) {
	a.auth.Logout(w, r)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *API) publicProfile(w http.ResponseWriter, r *http.Request) {
	target, err := a.db.UserByUsername(r.PathValue("username"))
	if err != nil {
		fail(w, 404, fmt.Errorf("user not found"))
		return
	}
	viewer, logged := auth.UserFrom(r)
	full := logged && (viewer.ID == target.ID || viewer.IsAdmin())
	proj, err := a.db.UserScopeProjection(target.ID, full)
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{
		"user":      map[string]any{"username": target.Username, "template": target.Template},
		"bookmarks": proj.Bookmarks, "groups": proj.Groups, "layout": a.readLayout("mine", target.ID),
		"scope":     map[string]bool{"full": full},
	})
}

// ---------- canvas layout ----------

type layoutItem struct {
	ID int64 `json:"id"`
	X  int   `json:"x"`
	Y  int   `json:"y"`
	W  int   `json:"w"`
	H  int   `json:"h"`
}

func layoutKey(scope string, uid int64) string {
	return "home_layout:" + scope + ":" + strconv.FormatInt(uid, 10)
}

func (a *API) readLayout(scope string, uid int64) []layoutItem {
	items := []layoutItem{}
	raw := a.db.Setting(layoutKey(scope, uid))
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &items)
	}
	return items
}

func (a *API) getLayout(w http.ResponseWriter, r *http.Request) {
	scope := r.URL.Query().Get("scope")
	if scope != "mine" {
		scope = "site"
	}
	uid := int64(model.ScopeSite)
	if scope == "mine" {
		if name := r.URL.Query().Get("user"); name != "" {
			target, err := a.db.UserByUsername(name)
			if err != nil {
				fail(w, 404, fmt.Errorf("user not found"))
				return
			}
			uid = target.ID
		} else {
			u, ok := currentUser(w, r)
			if !ok {
				return
			}
			uid = u.ID
		}
	}
	writeJSON(w, 200, map[string]any{"scope": scope, "items": a.readLayout(scope, uid)})
}

func (a *API) setLayout(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var req struct {
		Scope string       `json:"scope"`
		Items []layoutItem `json:"items"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	uid := int64(model.ScopeSite)
	if req.Scope == "mine" {
		uid = u.ID
	} else if !u.IsAdmin() {
		fail(w, 403, fmt.Errorf("administrator only"))
		return
	}
	if err := a.saveLayout(req.Scope, uid, u.Username, util.ClientIP(r), req.Items); err != nil {
		fail(w, 400, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "items": req.Items})
}

func (a *API) saveLayout(scope string, uid int64, actor, ip string, items []layoutItem) error {
	if scope != "site" && scope != "mine" {
		return fmt.Errorf("scope must be site or mine")
	}
	if len(items) > 200 {
		return fmt.Errorf("too many layout items")
	}
	seen := map[int64]bool{}
	for _, it := range items {
		if it.ID <= 0 || it.X < 0 || it.Y < 0 || it.W < 1 || it.H < 1 || it.X+it.W > 12 || it.Y > 500 || it.H > 8 || seen[it.ID] {
			return fmt.Errorf("invalid layout geometry")
		}
		seen[it.ID] = true
		var owner int64
		if err := a.db.QueryRow("SELECT user_id FROM bookmarks WHERE id=?", it.ID).Scan(&owner); err != nil || owner != uid {
			return fmt.Errorf("bookmark does not belong to this scope")
		}
	}
	if err := a.db.SetSetting(layoutKey(scope, uid), string(util.JSON(items))); err != nil {
		return err
	}
	_ = a.db.Audit(actor, "layout.update", scope, strconv.Itoa(len(items)), ip)
	return nil
}

// ---------- groups ----------

func (a *API) listGroups(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	groups, err := a.db.GroupView(u.ID)
	if err != nil {
		fail(w, 500, err)
		return
	}
	site, err := a.db.GroupView(model.ScopeSite)
	if err != nil {
		fail(w, 500, err)
		return
	}
	out := map[string]any{"groups": groups, "site_groups": site}
	if u.IsAdmin() {
		all, err := a.db.AllUserGroups()
		if err == nil {
			out["all_user_groups"] = all
		}
	}
	writeJSON(w, 200, out)
}

func (a *API) createGroup(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var g model.Group
	if err := decode(r, &g); err != nil {
		fail(w, 400, err)
		return
	}
	if g.UserID == 0 && !u.IsAdmin() {
		g.UserID = u.ID
	}
	if !a.mayWrite(u, g.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	if g.Name == "" && g.SourceGroupID <= 0 {
		fail(w, 400, fmt.Errorf("name is required"))
		return
	}
	groups, _, users, err := a.db.LoadScopeOwners()
	if err != nil {
		fail(w, 500, err)
		return
	}
	if g.ParentID > 0 {
		p, ok := groups[g.ParentID]
		if !ok || p.UserID != g.UserID {
			fail(w, 400, fmt.Errorf("invalid parent group"))
			return
		}
	}
	if g.SourceGroupID > 0 {
		src, ok := groups[g.SourceGroupID]
		if !ok {
			fail(w, 404, fmt.Errorf("source group not found"))
			return
		}
		if err := canMountSource(u, src); err != nil {
			fail(w, 403, err)
			return
		}
		if a.wouldCreateGroupCycle(groups, 0, g.ParentID, g.SourceGroupID) {
			fail(w, 400, fmt.Errorf("mount cycle detected"))
			return
		}
	}
	if !a.quotaCheck(w, u, g.UserID, "groups") {
		return
	}
	g.ID = 0
	if err := a.db.CreateGroup(&g); err != nil {
		fail(w, 500, err)
		return
	}
	var rg model.ResolvedGroup
	rg.Group = g
	rg.Resolve(groups, func(id int64) string { return ownerLabelAPI(id, users) })
	action := "group.create"
	if g.SourceGroupID > 0 {
		action = "group.mount"
	}
	_ = a.db.Audit(u.Username, action, rg.Name, util.JSON(rg), util.ClientIP(r))
	writeJSON(w, 201, rg)
}

func (a *API) updateGroup(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	// Parse the raw body once so we can tell an explicit "source_group_id: 0"
	// (detach) from the field being omitted (keep the current mount).
	var fields map[string]any
	if err := decode(r, &fields); err != nil {
		fail(w, 400, err)
		return
	}
	g := model.Group{
		Name:     strField(fields, "name"),
		ParentID: intField(fields, "parent_id"),
		Sort:     int(intField(fields, "sort")),
		Icon:     strField(fields, "icon"),
	}
	_, hasSource := fields["source_group_id"]
	if hasSource {
		g.SourceGroupID = intField(fields, "source_group_id")
	}

	g.ID = idParam(r)
	// owner is read from storage to prevent cross-user reassignment
	row := a.db.QueryRow("SELECT user_id FROM groups WHERE id=?", g.ID)
	var owner int64
	if err := row.Scan(&owner); err != nil {
		fail(w, 404, err)
		return
	}
	if !a.mayWrite(u, owner) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	g.UserID = owner

	groups, _, users, err := a.db.LoadScopeOwners()
	if err != nil {
		fail(w, 500, err)
		return
	}
	cur := groups[g.ID]
	// Preserve fields the client did not send; source_group_id uses presence
	// (so an explicit 0 detaches) while the rest use the usual keep-on-omit.
	if _, has := fields["name"]; !has {
		g.Name = cur.Name
	}
	if _, has := fields["parent_id"]; !has {
		g.ParentID = cur.ParentID
	}
	if _, has := fields["sort"]; !has {
		g.Sort = cur.Sort
	}
	if _, has := fields["icon"]; !has {
		g.Icon = cur.Icon
	}
	if !hasSource {
		g.SourceGroupID = cur.SourceGroupID
	}

	nextSource := g.SourceGroupID
	if nextSource > 0 {
		src, ok := groups[nextSource]
		if !ok {
			fail(w, 404, fmt.Errorf("source group not found"))
			return
		}
		if owner != 0 && src.UserID != 0 && src.UserID != u.ID && !u.IsAdmin() {
			fail(w, 403, fmt.Errorf("can only mount public or own groups"))
			return
		}
	}
	if g.ParentID > 0 {
		p, ok := groups[g.ParentID]
		if !ok || p.UserID != g.UserID {
			fail(w, 400, fmt.Errorf("invalid parent group"))
			return
		}
	}
	if a.wouldCreateGroupCycle(groups, g.ID, g.ParentID, nextSource) {
		fail(w, 400, fmt.Errorf("mount cycle detected"))
		return
	}
	if err := a.db.UpdateGroup(&g); err != nil {
		fail(w, 500, err)
		return
	}
	var rg model.ResolvedGroup
	rg.Group = g
	rg.Resolve(groups, func(id int64) string { return ownerLabelAPI(id, users) })
	_ = a.db.Audit(u.Username, "group.update", rg.Name, util.JSON(rg), util.ClientIP(r))
	writeJSON(w, 200, rg)
}

// strField / intField coerce loosely-decoded JSON fields to string / int64.
func strField(m map[string]any, key string) string {
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func intField(m map[string]any, key string) int64 {
	if v, ok := m[key]; ok {
		switch n := v.(type) {
		case float64:
			return int64(n)
		case int64:
			return n
		case int:
			return int64(n)
		case string:
			if iv, err := strconv.ParseInt(n, 10, 64); err == nil {
				return iv
			}
		}
	}
	return 0
}

func (a *API) deleteGroup(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var owner int64
	if err := a.db.QueryRow("SELECT user_id FROM groups WHERE id=?", idParam(r)).Scan(&owner); err != nil {
		fail(w, 404, err)
		return
	}
	if !a.mayWrite(u, owner) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	g, _ := a.db.QueryGroupByID(idParam(r))
	if err := a.db.DeleteGroup(idParam(r), owner); err != nil {
		fail(w, 500, err)
		return
	}
	action := "group.delete"
	if g.SourceGroupID > 0 {
		action = "group.unmount"
	}
	_ = a.db.Audit(u.Username, action, g.Name, util.JSON(g), util.ClientIP(r))
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---------- bookmarks ----------

func (a *API) listBookmarks(w http.ResponseWriter, r *http.Request) {
	// Mirrors the TS endpoint: anonymous gets the public site projection, a
	// signed-in caller gets site + their own (with mounts resolved).
	//
	// Admins can pin the projection to a single owner via ?owner=N (owner=0 is
	// the site/public scope). This is what the admin console's public-nav
	// management view uses: it needs the site bookmarks as a flat, complete
	// list (incl. non-public entries), which the merged personal projection
	// does not give.
	var userID int64
	isAdmin := false
	if u, ok := auth.UserFrom(r); ok {
		userID = u.ID
		isAdmin = u.IsAdmin()
	}
	ownerParam := r.URL.Query().Get("owner")
	switch {
	case isAdmin && ownerParam == "0":
		proj, err := a.db.ScopeProjection(0, false)
		if err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, 200, map[string]any{"bookmarks": proj.Bookmarks, "owner": int64(0)})
	case isAdmin && ownerParam != "" && ownerParam != "0":
		oid, err := strconv.ParseInt(ownerParam, 10, 64)
		if err != nil || oid <= 0 || oid == userID {
			fail(w, 400, fmt.Errorf("invalid owner"))
			return
		}
		proj, err := a.db.UserScopeProjection(oid, true)
		if err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, 200, map[string]any{"bookmarks": proj.Bookmarks, "owner": oid})
	default:
		// Preserve the original behaviour exactly: the merged personal list
		// always shows the site scope public-only, so an admin's everyday
		// browsing never surfaces non-public site entries. (Owner-pinned views
		// above are the explicit way to see a full scope.)
		proj, err := a.db.ScopeProjection(userID, false)
		if err != nil {
			fail(w, 500, err)
			return
		}
		writeJSON(w, 200, map[string]any{"bookmarks": proj.Bookmarks})
	}
}

func (a *API) createBookmark(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var b model.Bookmark
	if err := decode(r, &b); err != nil {
		fail(w, 400, err)
		return
	}
	if _, err := util.SafeURL(b.URL); err != nil {
		fail(w, 400, err)
		return
	}
	if !a.mayWrite(u, b.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	if !a.quotaCheck(w, u, b.UserID, "bookmarks") {
		return
	}
	if b.Title == "" {
		b.Title = b.URL
	}
	// A rating or pin supplied at create time is an explicit curation, so mark
	// it manual: the automatic rating job must not overwrite it later.
	if b.Rating > 0 || b.Pinned {
		b.RatingManual = true
	}
	if err := a.db.CreateBookmark(&b); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "bookmark.create", b.URL, util.JSON(b), util.ClientIP(r))
	writeJSON(w, 201, b)
}

// saveBookmark links an existing bookmark (normally a public navigation entry)
// into the caller's own collection as a live symlink: the new row points at the
// source and inherits its URL/title/icon/health. It is idempotent — saving the
// same canonical entry twice, or saving the same URL in another form, returns
// the existing link instead of duplicating.
func (a *API) saveBookmark(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	srcID := idParam(r)
	raw, err := a.db.BookmarkByID(srcID)
	if err != nil {
		fail(w, 404, fmt.Errorf("bookmark not found"))
		return
	}
	// If the caller pointed at a symlink, resolve it to its canonical source.
	src := raw
	if raw.IsSymlink() {
		if s, e := a.db.BookmarkByID(raw.Source()); e == nil {
			src = s
		}
	}
	// Visibility: only public entries, your own entries, or (for admins) any.
	if src.UserID != model.ScopeSite && src.UserID != u.ID && !src.IsPublic && !u.IsAdmin() {
		fail(w, 404, fmt.Errorf("bookmark not found"))
		return
	}

	// Optional {"group": "..."} or {"group_id": N} lets the UI drop the link
	// into a named / specific folder.
	var body struct {
		Group   string `json:"group"`
		GroupID int64  `json:"group_id"`
	}
	if r.ContentLength > 0 {
		_ = decode(r, &body)
	}

	groups, bookmarks, _, err := a.db.LoadScopeOwners()
	if err != nil {
		fail(w, 500, err)
		return
	}
	key := normalizeURL(src.URL)
	// Idempotency: if the caller already linked this source, or already saved
	// an item with the same URL (standalone or as a link), return it.
	for _, ex := range bookmarks {
		if ex.UserID != u.ID {
			continue
		}
		if ex.Source() == src.ID {
			writeJSON(w, 200, map[string]any{"id": ex.ID, "existed": true, "linked": true})
			return
		}
		if normalizeURL(ex.URL) == key {
			writeJSON(w, 200, map[string]any{"id": ex.ID, "existed": true, "linked": ex.IsSymlink()})
			return
		}
	}
	if !a.quotaCheck(w, u, u.ID, "bookmarks") {
		return
	}

	// Resolve the target group: explicit id > named folder > single top-level
	// > a freshly created "收藏夹" group.
	var targetGroup int64
	if body.GroupID > 0 {
		if g, ok := groups[body.GroupID]; ok && g.UserID == u.ID {
			targetGroup = g.ID
		}
	}
	if targetGroup == 0 {
		desired := strings.TrimSpace(body.Group)
		if desired == "" {
			desired = "收藏夹"
		}
		for _, g := range groups {
			if g.UserID != u.ID || g.ParentID != 0 {
				continue
			}
			name := g.Name
			if g.SourceGroupID > 0 && name == "" {
				if s, ok := groups[g.SourceGroupID]; ok {
					name = s.Name
				}
			}
			if name == desired {
				targetGroup = g.ID
				break
			}
		}
		if targetGroup == 0 {
			var top []model.Group
			for _, g := range groups {
				if g.UserID == u.ID && g.ParentID == 0 && g.SourceGroupID == 0 {
					top = append(top, g)
				}
			}
			switch {
			case len(top) == 1:
				targetGroup = top[0].ID
			default:
				g := model.Group{UserID: u.ID, Name: desired, Sort: len(groups) + 1, Icon: "★"}
				if e := a.db.CreateGroup(&g); e == nil {
					targetGroup = g.ID
				}
			}
		}
	}

	// Create the live symlink: source_id -> src.ID, no metadata duplicated.
	s := src.ID
	sym := model.Bookmark{
		UserID:   u.ID,
		SourceID: &s,
		URL:      src.URL,
		IsPublic: true,
		Metadata: "{}",
		GroupIDs: []int64{targetGroup},
	}
	if err := a.db.CreateBookmark(&sym); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "bookmark.link", src.Title, util.JSON(sym), util.ClientIP(r))
	writeJSON(w, 201, map[string]any{"id": sym.ID, "source_id": src.ID, "linked": true, "existed": false})
}

// normalizeURL keeps duplicate detection stable across trailing slashes and the
// harmless casing differences of scheme and host.
func normalizeURL(raw string) string {
	s := strings.TrimSpace(raw)
	if pu, err := url.Parse(s); err == nil && pu.Host != "" {
		pu.Scheme = strings.ToLower(pu.Scheme)
		pu.Host = strings.ToLower(pu.Host)
		pu.Fragment = ""
		s = pu.String()
	}
	return strings.TrimRight(strings.ToLower(s), "/")
}

func (a *API) updateBookmark(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var fields map[string]any
	if err := decode(r, &fields); err != nil {
		fail(w, 400, err)
		return
	}
	b, err := a.db.BookmarkByID(idParam(r))
	if err != nil {
		fail(w, 404, err)
		return
	}
	if !a.mayWrite(u, b.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	_, hasURL := fields["url"]
	_, hasTitle := fields["title"]
	_, hasDesc := fields["description"]
	_, hasPublic := fields["is_public"]
	_, hasGroups := fields["group_ids"]
	_, hasUser := fields["user_id"]
	detach := boolField(fields, "detach")

	var src model.Bookmark
	wasSymlink := b.IsSymlink()
	if wasSymlink {
		if s, e := a.db.BookmarkByID(b.Source()); e == nil {
			src = s
		}
	}
	// A URL change that differs from the source (or an explicit detach) turns a
	// symlink into a standalone copy: materialize the source fields first, then
	// apply the user's edits to the now-independent bookmark.
	wantsURLChange := wasSymlink && hasURL && normalizeURL(strField(fields, "url")) != normalizeURL(src.URL)
	detaching := wasSymlink && (detach || wantsURLChange)
	if detaching {
		b.URL = src.URL
		if b.Title == "" {
			b.Title = src.Title
		}
		if b.Description == "" {
			b.Description = src.Description
		}
		b.IconURL = src.IconURL
		b.IconMIME = src.IconMIME
		b.LastStatus = src.LastStatus
		b.LastError = src.LastError
		b.LastChecked = src.LastChecked
	}
	linked := wasSymlink && !detaching
	switch {
	case linked:
		// Symlink edit: keep the live link. An empty (or source-matching) value
		// is stored as "" so it keeps inheriting future source updates.
		if hasTitle {
			nt := strings.TrimSpace(strField(fields, "title"))
			if nt != "" && nt != src.Title {
				b.Title = nt
			} else {
				b.Title = ""
			}
		}
		if hasDesc {
			nd := strField(fields, "description")
			if nd != src.Description {
				b.Description = nd
			} else {
				b.Description = ""
			}
		}
	default:
		if hasURL {
			ru := strings.TrimSpace(strField(fields, "url"))
			if _, e := util.SafeURL(ru); e != nil {
				fail(w, 400, fmt.Errorf("valid http/https url is required"))
				return
			}
			b.URL = ru
		}
		if hasTitle {
			b.Title = strings.TrimSpace(strField(fields, "title"))
			if b.Title == "" {
				b.Title = b.URL
			}
		}
		if hasDesc {
			b.Description = strField(fields, "description")
		}
		if v, hasIcon := fields["icon_url"]; hasIcon {
			b.IconURL = fmt.Sprint(v)
		}
	}
	if hasPublic {
		b.IsPublic = boolField(fields, "is_public")
	}
	if hasGroups {
		if arr, ok := fields["group_ids"].([]any); ok {
			ids := []int64{}
			for _, x := range arr {
				if gid := intFieldFromAny(x); gid > 0 {
					ids = append(ids, gid)
				}
			}
			b.GroupIDs = ids
		}
	}
	if u.IsAdmin() && hasUser {
		if intFieldFromAny(fields["user_id"]) == 0 {
			b.UserID = 0
		} else {
			b.UserID = u.ID
		}
	}
	// Rating / pinning: pointer semantics (absent = keep stored value).
	// Symlink rating inherits from the source, so only the pin is a local
	// override on a linked bookmark. An explicit null rating hands the value
	// back to the automatic job (rating_manual=0).
	if v, has := fields["rating"]; has && !linked {
		if v == nil {
			auto := true
			b.RatingAutoSet = &auto
		} else if iv := intFieldFromAny(v); iv >= 0 {
			ri := int(iv)
			b.RatingSet = &ri
		}
	}
	if _, has := fields["pinned"]; has {
		pv := boolField(fields, "pinned")
		b.PinnedSet = &pv
	}
	if detaching {
		zero := int64(0)
		b.SourceID = &zero
	}
	if err := a.db.UpdateBookmark(&b); err != nil {
		fail(w, 500, err)
		return
	}
	_, bookmarks, _, _ := a.db.LoadScopeOwners()
	var rb model.ResolvedBookmark
	rb.Bookmark = b
	rb.Resolve(bookmarks)
	action := "bookmark.update"
	if detaching {
		action = "bookmark.detach"
	}
	_ = a.db.Audit(u.Username, action, rb.Title, util.JSON(rb), util.ClientIP(r))
	writeJSON(w, 200, rb)
}

// boolField coerces a loosely-decoded JSON field to bool.
func boolField(m map[string]any, key string) bool {
	if v, ok := m[key]; ok {
		if b, ok := v.(bool); ok {
			return b
		}
	}
	return false
}

// intFieldFromAny coerces a JSON number (or numeric string) to int64.
func intFieldFromAny(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case int64:
		return n
	case int:
		return int64(n)
	case string:
		if iv, err := strconv.ParseInt(n, 10, 64); err == nil {
			return iv
		}
	}
	return 0
}

func (a *API) deleteBookmark(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	b, err := a.db.BookmarkByID(idParam(r))
	if err != nil {
		fail(w, 404, fmt.Errorf("bookmark not found"))
		return
	}
	if !a.mayWrite(u, b.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	// Materialize any symlinks pointing at this record so users don't silently
	// lose saved items when the canonical entry goes away.
	if b.IsSymlink() || hasSymlinksPointing(a.db, b.ID) {
		_ = a.db.MaterializeSymlinksOf(b.ID)
	}
	if err := a.db.DeleteBookmark(b.ID, b.UserID); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "bookmark.delete", b.Title, util.JSON(b), util.ClientIP(r))
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// hasSymlinksPointing reports whether any bookmark references the given id as
// its source (i.e. deleting it would break other users' live links).
func hasSymlinksPointing(d *data.DB, id int64) bool {
	var n int
	_ = d.QueryRow("SELECT COUNT(*) FROM bookmarks WHERE source_id=?", id).Scan(&n)
	return n > 0
}

func (a *API) checkBookmark(w http.ResponseWriter, r *http.Request) {
	if _, ok := currentUser(w, r); !ok {
		return
	}
	b, err := a.db.BookmarkByID(idParam(r))
	if err != nil {
		fail(w, 404, err)
		return
	}
	res := health.Probe(b.URL, a.cfg.AllowLANProbe)
	status := res.Status
	if status == 0 {
		status = 599
	}
	_ = a.db.UpdateProbe(b.ID, status, res.Error, util.Now())
	writeJSON(w, 200, res)
}

func (a *API) refreshBookmark(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	b, err := a.db.BookmarkByID(idParam(r))
	if err != nil {
		fail(w, 404, err)
		return
	}
	if !a.mayWrite(u, b.UserID) {
		fail(w, 403, fmt.Errorf("forbidden"))
		return
	}
	info := meta.Fetch(b.URL)
	if info.Title != "" {
		b.Title = info.Title
	}
	if info.Description != "" {
		b.Description = info.Description
	}
	if info.IconURL != "" {
		b.IconURL = info.IconURL
	}
	b.Metadata = util.JSON(info)
	if err := a.db.UpdateBookmark(&b); err != nil {
		fail(w, 500, err)
		return
	}
	icon, mime := meta.Icon(b.URL, info)
	if err := a.db.UpdateIcon(b.ID, icon, mime, b.IconURL); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "title": b.Title, "icon_mime": mime})
}

// goLink records analytics then redirects. It is the only tracked entry point.
// A symlink is resolved to its canonical source so the click and the redirect
// both attribute to the real entry (the canonical's count drives the badge).
func (a *API) goLink(w http.ResponseWriter, r *http.Request) {
	raw, err := a.db.BookmarkByID(idParam(r))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	canonical := raw
	if raw.IsSymlink() {
		if s, e := a.db.BookmarkByID(raw.Source()); e == nil {
			canonical = s
		}
	}
	if _, e := util.SafeURL(canonical.URL); e != nil {
		http.NotFound(w, r)
		return
	}
	caller, logged := auth.UserFrom(r)
	// An entry is hidden only when BOTH the raw row and its source are private
	// AND the caller cannot see either of them (not admin, not the owner of the
	// raw row or the canonical row). This matches the TS privacy rule exactly.
	visible := raw.IsPublic || canonical.IsPublic
	if !visible && logged {
		visible = caller.IsAdmin() || caller.ID == raw.UserID || caller.ID == canonical.UserID
	}
	if !visible {
		http.NotFound(w, r)
		return
	}
	ip := util.ClientIP(r)
	country, region, city := a.geo.Lookup(ip)
	if country == "" {
		country = strings.ToUpper(r.Header.Get("CF-IPCountry"))
	}
	if a.db.Settings().MaskedIP {
		ip = util.MaskIP(ip)
	}
	var uid int64
	if logged {
		uid = caller.ID
	}
	_ = a.db.RecordClick(&model.Click{
		BookmarkID: canonical.ID, UserID: uid, IP: ip, Country: country, Region: region, City: city,
		Referer: r.Header.Get("Referer"), UA: r.UserAgent(), CreatedAt: util.Now(),
	})
	http.Redirect(w, r, canonical.URL, http.StatusFound)
}

// ---------- stats / audit / tasks ----------

func (a *API) stats(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	days := 30
	if v := r.URL.Query().Get("days"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n < 3660 {
			days = n
		}
	}
	since := util.Now() - int64(days)*86400
	clicks, _ := a.db.ListClicks(since, 5000, 0)
	byCountry := map[string]int{}
	byReferer := map[string]int{}
	byDay := map[string]int{}
	for _, c := range clicks {
		key := c.Country
		if key == "" {
			key = "Unknown"
		}
		byCountry[key]++
		ref := c.Referer
		if ref == "" {
			ref = "direct"
		} else if u, err := util.SafeURL(ref); err == nil {
			ref = u.Host
		}
		byReferer[ref]++
		byDay[time.Unix(c.CreatedAt, 0).UTC().Format("2006-01-02")]++
	}
	rows, _ := a.db.Query("SELECT id,title,click_count,last_status,last_error FROM bookmarks ORDER BY click_count DESC LIMIT 20")
	type bmStat struct {
		ID     int64  `json:"id"`
		Title  string `json:"title"`
		Clicks int64  `json:"clicks"`
		Status int    `json:"status"`
		Error  string `json:"error"`
	}
	top := []bmStat{}
	if rows != nil {
		for rows.Next() {
			var s bmStat
			_ = rows.Scan(&s.ID, &s.Title, &s.Clicks, &s.Status, &s.Error)
			top = append(top, s)
		}
		rows.Close()
	}
	writeJSON(w, 200, map[string]any{
		"days": days, "total": len(clicks), "by_country": byCountry,
		"by_referer": byReferer, "by_day": byDay, "top_bookmarks": top,
	})
}

func (a *API) audit(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	days := 30
	if v := r.URL.Query().Get("days"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			days = n
		}
	}
	limit := 500
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n < 10000 {
			limit = n
		}
	}
	rows, err := a.db.ListAudit(util.Now()-int64(days)*86400, limit)
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"audit": rows})
}

func (a *API) tasks(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	tasks, err := a.db.ListTasks()
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"tasks": tasks})
}

func (a *API) runTask(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	var req struct {
		Kind string `json:"kind"`
		ID   int64  `json:"id"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if req.Kind == "" {
		tasks, _ := a.db.ListTasks()
		for _, t := range tasks {
			if t.ID == req.ID {
				req.Kind = t.Kind
			}
		}
	}
	detail, err := a.sched.RunNow(req.Kind)
	if err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "task.run", req.Kind, detail, util.ClientIP(r))
	writeJSON(w, 200, map[string]any{"ok": true, "detail": detail})
}

// ---------- admin ----------

func (a *API) adminUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	users, err := a.db.ListUsers()
	if err != nil {
		fail(w, 500, err)
		return
	}
	// Attach per-account usage so the console can show "1/200" without a second
	// round trip per row.
	usage := make(map[int64]model.Usage, len(users))
	for _, u := range users {
		if n, err := a.db.Usage(u.ID); err == nil {
			usage[u.ID] = n
		}
	}
	writeJSON(w, 200, map[string]any{
		"users": users, "usage": usage,
		"max_free_users": a.cfg.MaxFreeUsers,
		"tiers":          tierTable(),
		"me":             mustUser(r).ID,
	})
}

// tierTable renders the plan catalogue for the console, including the staff
// exemption so the UI can explain why an admin row shows "unlimited".
func tierTable() []model.Tier {
	out := []model.Tier{model.StaffTier}
	for _, name := range model.TierNames() {
		out = append(out, model.TierFor(name))
	}
	return out
}

// mustUser returns the signed-in account; adminOnly has already validated it.
func mustUser(r *http.Request) model.User {
	u, _ := auth.UserFrom(r)
	return u
}

func (a *API) adminCreateUser(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	var req struct {
		Username string `json:"username"`
		Email    string `json:"email"`
		Password string `json:"password"`
		Role     string `json:"role"`
		Level    string `json:"level"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if len(req.Password) < 10 {
		fail(w, 400, fmt.Errorf("password must be at least 10 characters"))
		return
	}
	if req.Role == "" {
		req.Role = "user"
	}
	if req.Level == "" {
		req.Level = "free"
	}
	if !validRole(req.Role) {
		fail(w, 400, fmt.Errorf("role must be owner, admin or user"))
		return
	}
	if !validLevel(req.Level) {
		fail(w, 400, fmt.Errorf("level must be free, pro or enterprise"))
		return
	}
	if strings.TrimSpace(req.Username) == "" || strings.TrimSpace(req.Email) == "" {
		fail(w, 400, fmt.Errorf("username and email are required"))
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		fail(w, 500, err)
		return
	}
	newUser := model.User{Username: req.Username, Email: req.Email, Role: req.Role, Level: req.Level, Status: "active", Template: "grid", Locale: "zh-CN", Theme: "system"}
	if err := a.db.CreateUser(&newUser, hash); err != nil {
		fail(w, 409, err)
		return
	}
	_ = a.db.Audit(u.Username, "user.create", req.Username, util.JSON(req), util.ClientIP(r))
	// Re-read so DB defaults (default_scope, search_include_site) reach the UI
	// instead of the zero values of the struct we just inserted.
	if fresh, err := a.db.UserByID(newUser.ID); err == nil {
		writeJSON(w, 201, fresh)
		return
	}
	writeJSON(w, 201, newUser)
}

func (a *API) adminUpdateUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := adminOnly(w, r)
	if !ok {
		return
	}
	id := idParam(r)
	// Pointer fields keep "not sent" distinguishable from "set to empty", so a
	// partial update from the console cannot wipe a column by omission.
	var req struct {
		Email    *string `json:"email"`
		Role     *string `json:"role"`
		Level    *string `json:"level"`
		Status   *string `json:"status"`
		Password *string `json:"password"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	old, err := a.db.UserByID(id)
	if err != nil {
		fail(w, 404, err)
		return
	}

	email, role, level, status := old.Email, old.Role, old.Level, old.Status
	if req.Email != nil {
		email = strings.TrimSpace(*req.Email)
	}
	if req.Role != nil {
		role = *req.Role
	}
	if req.Level != nil {
		level = *req.Level
	}
	if req.Status != nil {
		status = *req.Status
	}
	if email == "" {
		fail(w, 400, fmt.Errorf("email is required"))
		return
	}
	if !validRole(role) {
		fail(w, 400, fmt.Errorf("role must be owner, admin or user"))
		return
	}
	if !validLevel(level) {
		fail(w, 400, fmt.Errorf("level must be free, pro or enterprise"))
		return
	}
	if status != "active" && status != "disabled" {
		fail(w, 400, fmt.Errorf("status must be active or disabled"))
		return
	}

	// The owner account is the installation anchor: its role is fixed, and it
	// cannot be switched off while it is the last active owner.
	if old.Role == "owner" && role != "owner" {
		fail(w, 400, fmt.Errorf("owner role cannot be changed"))
		return
	}
	if old.Role == "owner" && status != "active" {
		if n, err := a.db.CountActiveOwners(); err == nil && n <= 1 {
			fail(w, 400, fmt.Errorf("cannot disable the last active owner"))
			return
		}
	}
	// Self-lockout guard: an admin may edit themselves, but not out of the room.
	if id == actor.ID {
		if status != "active" {
			fail(w, 400, fmt.Errorf("you cannot disable your own account"))
			return
		}
		if role != actor.Role {
			fail(w, 400, fmt.Errorf("you cannot change your own role"))
			return
		}
	}

	if req.Password != nil && *req.Password != "" {
		if len(*req.Password) < 10 {
			fail(w, 400, fmt.Errorf("password must be at least 10 characters"))
			return
		}
		hash, err := auth.HashPassword(*req.Password)
		if err != nil {
			fail(w, 500, err)
			return
		}
		if err := a.db.SetPassword(id, hash); err != nil {
			fail(w, 500, err)
			return
		}
		// A reset invalidates existing sessions, otherwise an attacker holding a
		// stolen cookie would survive the very act of locking them out.
		_ = a.db.DeleteSessionsForUser(id)
		_ = a.db.Audit(actor.Username, "user.password_reset", old.Username, "", util.ClientIP(r))
	}
	if status != old.Status {
		_ = a.db.DeleteSessionsForUser(id)
	}

	if err := a.db.AdminUpdateUser(id, email, role, level, status); err != nil {
		fail(w, 409, err)
		return
	}
	_ = a.db.Audit(actor.Username, "user.update", old.Username,
		util.JSON(map[string]any{"email": email, "role": role, "level": level, "status": status}),
		util.ClientIP(r))
	if fresh, err := a.db.UserByID(id); err == nil {
		writeJSON(w, 200, fresh)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// adminDeleteUser removes an account and its content. It refuses to delete the
// caller or the last active owner, which would otherwise brick the console.
func (a *API) adminDeleteUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := adminOnly(w, r)
	if !ok {
		return
	}
	id := idParam(r)
	if id == actor.ID {
		fail(w, 400, fmt.Errorf("you cannot delete your own account"))
		return
	}
	old, err := a.db.UserByID(id)
	if err != nil {
		fail(w, 404, err)
		return
	}
	if old.Role == "owner" {
		if n, err := a.db.CountActiveOwners(); err == nil && n <= 1 {
			fail(w, 400, fmt.Errorf("cannot delete the last active owner"))
			return
		}
	}
	if err := a.db.DeleteUser(id); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(actor.Username, "user.delete", old.Username, "", util.ClientIP(r))
	writeJSON(w, 200, map[string]any{"ok": true})
}

func validRole(role string) bool {
	return role == "owner" || role == "admin" || role == "user"
}

func validLevel(level string) bool {
	for _, n := range model.TierNames() {
		if level == n {
			return true
		}
	}
	return false
}

func (a *API) adminGetSettings(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	s := a.db.Settings()
	// Secrets are write-only from the browser's perspective.
	s.OAuthClientSecret = ""
	writeJSON(w, 200, s)
}

// adminOAuthTest is the console's "test connection" button: it resolves the
// configured issuer's discovery document, bypassing the cache, and returns the
// endpoints plus the round-trip time so a slow IdP is visible before users hit it.
func (a *API) adminOAuthTest(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	var body struct {
		Issuer string `json:"issuer"`
	}
	_ = decode(r, &body)
	issuer := strings.TrimSpace(body.Issuer)
	if issuer == "" {
		issuer = a.db.Settings().OAuthIssuer
	}
	if issuer == "" {
		fail(w, 400, fmt.Errorf("oauth_issuer is not configured"))
		return
	}
	info, took, err := a.auth.ProbeDiscovery(issuer)
	if err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error(), "ms": took})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "ms": took, "info": info})
}

// adminOAuthLink persists any submitted coordinates, probes the issuer live and
// only on success flips oauth_enabled so the login button appears. It replaces
// the old "test connection" action with an explicit link step.
func (a *API) adminOAuthLink(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	var raw map[string]any
	_ = decode(r, &raw)
	if len(raw) > 0 {
		if err := validateOAuthSettings(raw); err != nil {
			fail(w, 400, err)
			return
		}
		for k, v := range raw {
			if !strings.HasPrefix(k, "oauth_") || k == "oauth_enabled" {
				continue
			}
			if k == "oauth_client_secret" {
				if str, ok := v.(string); !ok || str == "" {
					continue
				}
			}
			value := ""
			switch x := v.(type) {
			case string:
				value = x
			case bool:
				value = "0"
				if x {
					value = "1"
				}
			default:
				value = util.JSON(v)
			}
			if err := a.db.SetSetting(k, value); err != nil {
				fail(w, 500, err)
				return
			}
		}
	}
	s := a.db.Settings()
	issuer := strings.TrimSpace(s.OAuthIssuer)
	if issuer == "" || s.OAuthClientID == "" {
		fail(w, 400, fmt.Errorf("issuer and client id are required before linking"))
		return
	}
	info, took, err := a.auth.ProbeDiscovery(issuer)
	if err != nil {
		// A failed probe must never leave the provider enabled.
		_ = a.db.SetSetting("oauth_enabled", "0")
		a.auth.Reload()
		writeJSON(w, 200, map[string]any{"ok": false, "error": err.Error(), "ms": took, "linked": false})
		return
	}
	if err := a.db.SetSetting("oauth_enabled", "1"); err != nil {
		fail(w, 500, err)
		return
	}
	a.auth.Reload()
	_ = a.db.Audit(u.Username, "sso.link", "wimotek/oauth", issuer, util.ClientIP(r))
	writeJSON(w, 200, map[string]any{"ok": true, "ms": took, "info": info, "linked": true})
}

// adminOAuthUnlink disables the SSO login method but keeps the stored config so
// an admin can re-link without retyping the coordinates.
func (a *API) adminOAuthUnlink(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	if err := a.db.SetSetting("oauth_enabled", "0"); err != nil {
		fail(w, 500, err)
		return
	}
	a.auth.Reload()
	_ = a.db.Audit(u.Username, "sso.unlink.provider", "wimotek/oauth", "", util.ClientIP(r))
	writeJSON(w, 200, map[string]bool{"ok": true, "linked": false})
}

// adminOIDCProvider reports the built-in OIDC provider surface. This app can act
// as an identity provider for agents and external systems, so the console needs
// the real endpoint list rather than a paragraph of documentation.
func (a *API) adminOIDCProvider(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	clients, _ := a.db.ListOIDCClients()
	bound, _ := a.db.CountBoundUsers("wimotek")
	writeJSON(w, 200, map[string]any{
		"provider": a.auth.ProviderInfo(),
		"clients":  clients,
		"bound":    bound,
	})
}

// validateOAuthSettings rejects coordinates that would break login later.
// Only the fields present in the payload are checked, so a partial save from the
// console never fails because of a value it did not send.
func validateOAuthSettings(raw map[string]any) error {
	str := func(k string) (string, bool) {
		v, ok := raw[k]
		if !ok {
			return "", false
		}
		s, _ := v.(string)
		return strings.TrimSpace(s), true
	}
	if iss, ok := str("oauth_issuer"); ok && iss != "" {
		u, err := url.Parse(iss)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return fmt.Errorf("oauth_issuer must be an absolute https URL")
		}
		if u.Scheme == "http" && !strings.HasPrefix(u.Hostname(), "127.0.0.1") && u.Hostname() != "localhost" {
			return fmt.Errorf("oauth_issuer must use https (http is only allowed for localhost)")
		}
	}
	if red, ok := str("oauth_redirect_uri"); ok && red != "" {
		u, err := url.Parse(red)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return fmt.Errorf("oauth_redirect_uri must be an absolute URL")
		}
		if !strings.HasSuffix(u.Path, "/auth/callback") {
			return fmt.Errorf("oauth_redirect_uri must end with /auth/callback")
		}
	}
	return nil
}

func (a *API) adminIdentities(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	ids, err := a.db.UserIdentities(idParam(r))
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"identities": ids})
}
func (a *API) adminUnlinkIdentity(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	provider, subject := r.PathValue("provider"), r.PathValue("subject")
	if err := a.auth.UnlinkIdentity(idParam(r), provider, subject); err != nil {
		fail(w, 409, err)
		return
	}
	_ = a.db.Audit(u.Username, "sso.unlink", provider, subject, util.ClientIP(r))
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *API) adminSetSettings(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	var raw map[string]any
	if err := decode(r, &raw); err != nil {
		fail(w, 400, err)
		return
	}
	// Validate the OAuth coordinates before persisting anything: a malformed
	// issuer silently breaks every SSO login, and the failure only shows up
	// later as an opaque redirect error on the login page.
	if err := validateOAuthSettings(raw); err != nil {
		fail(w, 400, err)
		return
	}
	old := a.db.Settings()
	oauthChanged := false
	oauthConfigChanged := false
	for k, v := range raw {
		if strings.HasPrefix(k, "oauth_") {
			oauthChanged = true
		}
		// Redacted fields stay unchanged when the admin sends an empty value.
		if k == "oauth_client_secret" {
			if str, ok := v.(string); !ok || str == "" {
				continue
			}
		}
		// Plan catalogue is a JSON array, not a scalar setting. Validate before
		// touching storage so a malformed payload cannot wipe the quotas.
		if k == "tiers" {
			b, err := json.Marshal(v)
			if err != nil {
				fail(w, 400, fmt.Errorf("invalid tiers payload"))
				return
			}
			var list []model.Tier
			if err := json.Unmarshal(b, &list); err != nil || model.ValidateTiers(list) != nil {
				fail(w, 400, fmt.Errorf("tiers must include free/pro/enterprise with non-negative quotas"))
				return
			}
			if err := a.db.SetSetting("tiers", string(b)); err != nil {
				fail(w, 500, err)
				return
			}
			_ = model.SetTiers(list)
			continue
		}
		value := ""
		switch x := v.(type) {
		case string:
			value = x
		case bool:
			value = "0"
			if x {
				value = "1"
			}
		default:
			value = util.JSON(v)
		}
		// Editing the coordinates invalidates an existing link: the probe was
		// performed against the previous issuer/credentials.
		switch k {
		case "oauth_issuer":
			oauthConfigChanged = oauthConfigChanged || value != old.OAuthIssuer
		case "oauth_client_id":
			oauthConfigChanged = oauthConfigChanged || value != old.OAuthClientID
		case "oauth_client_secret":
			oauthConfigChanged = oauthConfigChanged || value != old.OAuthClientSecret
		case "oauth_redirect_uri":
			oauthConfigChanged = oauthConfigChanged || value != old.OAuthRedirectURI
		}
		switch k {
		case "site_name", "issuer", "allow_register", "default_public", "turnstile_site_key",
			"turnstile_secret", "masked_ip", "social_providers", "oauth_issuer", "oauth_client_id",
			"oauth_client_secret", "oauth_redirect_uri", "oauth_allow_signup":
			if err := a.db.SetSetting(k, value); err != nil {
				fail(w, 500, err)
				return
			}
		}
	}
	if oauthConfigChanged {
		_ = a.db.SetSetting("oauth_enabled", "0")
	}
	if oauthChanged {
		a.auth.Reload()
	}
	_ = a.db.Audit(u.Username, "settings.update", "", util.JSON(raw), util.ClientIP(r))
	s := a.db.Settings()
	s.OAuthClientSecret = ""
	writeJSON(w, 200, s)
}

// ---------- import / export ----------

type exportFilter struct {
	From       int64  `json:"from"`
	To         int64  `json:"to"`
	BookmarkID int64  `json:"bookmark_id"`
	Country    string `json:"country"`
	Format     string `json:"format"` // json | html
}

func (a *API) export(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	f := exportFilter{}
	if v := r.URL.Query().Get("from"); v != "" {
		f.From, _ = strconv.ParseInt(v, 10, 64)
	}
	if v := r.URL.Query().Get("to"); v != "" {
		f.To, _ = strconv.ParseInt(v, 10, 64)
	}
	f.BookmarkID, _ = strconv.ParseInt(r.URL.Query().Get("bookmark_id"), 10, 64)
	f.Country = r.URL.Query().Get("country")
	f.Format = r.URL.Query().Get("format")
	if f.From == 0 {
		f.From = util.Now() - 365*86400
	}
	if f.To == 0 {
		f.To = util.Now()
	}
	clicks, _ := a.db.ListClicks(f.From, 100000, f.BookmarkID)
	filtered := []model.Click{}
	for _, c := range clicks {
		if c.CreatedAt > f.To {
			continue
		}
		if f.Country != "" && !strings.EqualFold(c.Country, f.Country) {
			continue
		}
		filtered = append(filtered, c)
	}
	if f.Format == "html" {
		items, _ := a.db.ListBookmarks(model.ScopeSite, false)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="nav-bookmarks.html"`)
		_, _ = io.WriteString(w, "<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n<TITLE>Bookmarks</TITLE>\n<H1>Bookmarks</H1>\n<DL><p>\n")
		for _, b := range items {
			_, _ = fmt.Fprintf(w, "<DT><A HREF=\"%s\" ADD_DATE=\"%d\">%s</A>\n", html.EscapeString(b.URL), b.CreatedAt, html.EscapeString(b.Title))
		}
		_, _ = io.WriteString(w, "</DL><p>\n")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="nav-export.json"`)
	_ = json.NewEncoder(w).Encode(map[string]any{"exported_at": util.Now(), "filter": f, "clicks": filtered})
}

var linkRE = regexp.MustCompile(`(?is)<A\s[^>]*HREF="([^"]+)"[^>]*>(.*?)</A>`)

func (a *API) importData(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, 16<<20))
	if err != nil {
		fail(w, 400, err)
		return
	}
	type incoming struct {
		URL         string  `json:"url"`
		Title       string  `json:"title"`
		Description string  `json:"description"`
		GroupIDs    []int64 `json:"group_ids"`
	}
	items := []incoming{}
	trimmed := strings.TrimSpace(string(body))
	if strings.HasPrefix(trimmed, "[") || strings.HasPrefix(trimmed, "{") {
		var wrapper struct {
			Bookmarks []incoming `json:"bookmarks"`
			Links     []incoming `json:"links"`
		}
		if err := json.Unmarshal(body, &wrapper); err == nil {
			items = append(items, wrapper.Bookmarks...)
			items = append(items, wrapper.Links...)
		} else {
			var single []incoming
			if err := json.Unmarshal(body, &single); err == nil {
				items = single
			}
		}
	} else {
		for _, m := range linkRE.FindAllStringSubmatch(trimmed, -1) {
			title := strings.TrimSpace(stripTags(m[2]))
			items = append(items, incoming{URL: html.UnescapeString(m[1]), Title: html.UnescapeString(title)})
		}
	}
	imported, failed := 0, 0
	for _, it := range items {
		if _, err := util.SafeURL(it.URL); err != nil {
			failed++
			continue
		}
		b := model.Bookmark{UserID: u.ID, URL: it.URL, Title: it.Title, Description: it.Description, IsPublic: a.db.Settings().DefaultPublic, GroupIDs: it.GroupIDs, Metadata: "{}"}
		if b.Title == "" {
			b.Title = it.URL
		}
		if err := a.db.CreateBookmark(&b); err != nil {
			failed++
		} else {
			imported++
		}
	}
	_ = a.db.Audit(u.Username, "bookmark.import", "", fmt.Sprintf("imported=%d failed=%d", imported, failed), util.ClientIP(r))
	writeJSON(w, 200, map[string]any{"imported": imported, "failed": failed, "total": len(items)})
}

func stripTags(s string) string {
	re := regexp.MustCompile(`<[^>]+>`)
	return re.ReplaceAllString(s, "")
}

// ---------- API tokens / OIDC clients ----------

func (a *API) listTokens(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	tokens, err := a.db.ListTokens(u.ID)
	if err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]any{"tokens": tokens})
}

func (a *API) createToken(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	var req struct {
		Name   string `json:"name"`
		Scopes string `json:"scopes"`
	}
	if err := decode(r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	if req.Scopes == "" {
		req.Scopes = "read,write"
	}
	if !a.quotaCheck(w, u, u.ID, "tokens") {
		return
	}
	token := "nav_" + util.RandomB64(32)
	sum := sha256.Sum256([]byte(token))
	id, err := a.db.CreateToken(u.ID, req.Name, base64.RawURLEncoding.EncodeToString(sum[:]), req.Scopes)
	if err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "token.create", req.Name, "", util.ClientIP(r))
	writeJSON(w, 201, map[string]any{"id": id, "token": token, "name": req.Name, "scopes": req.Scopes})
}

func (a *API) deleteToken(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		return
	}
	if err := a.db.DeleteToken(idParam(r), u.ID); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *API) listClients(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	clients, _ := a.db.ListOIDCClients()
	writeJSON(w, 200, map[string]any{"clients": clients})
}

func (a *API) saveClient(w http.ResponseWriter, r *http.Request) {
	if _, ok := adminOnly(w, r); !ok {
		return
	}
	var c model.OIDCClient
	if err := decode(r, &c); err != nil {
		fail(w, 400, err)
		return
	}
	if c.ID == "" || c.RedirectURIs == "" {
		fail(w, 400, fmt.Errorf("id and redirect_uris are required"))
		return
	}
	if c.Secret == "" {
		c.Secret = util.Random(32)
	}
	if c.GrantTypes == "" {
		c.GrantTypes = "authorization_code,refresh_token"
	}
	if err := a.db.UpsertOIDCClient(c); err != nil {
		fail(w, 500, err)
		return
	}
	writeJSON(w, 200, c)
}

// deleteClient revokes a relying party registration. Confined to admins: an
// agent's client id is a credential, not user content.
func (a *API) deleteClient(w http.ResponseWriter, r *http.Request) {
	u, ok := adminOnly(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	if id == "" {
		fail(w, 400, fmt.Errorf("client id is required"))
		return
	}
	if err := a.db.DeleteOIDCClient(id); err != nil {
		fail(w, 500, err)
		return
	}
	_ = a.db.Audit(u.Username, "oidc.client_delete", id, "", util.ClientIP(r))
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---------- MCP webhook ----------

type rpcRequest struct {
	JSONRPC string         `json:"jsonrpc"`
	Method  string         `json:"method"`
	Params  map[string]any `json:"params"`
	ID      any            `json:"id"`
}

// mcpID coerces a JSON param to a bookmark id (0 when absent/invalid).
func mcpID(v any) int64 { return intFieldFromAny(v) }

// mcpBool coerces a JSON param to bool (true when absent).
func mcpBool(v any) bool {
	if b, ok := v.(bool); ok {
		return b
	}
	return true
}

// applyRating curation path shared by the REST update and the MCP set_rating
// method: it writes the rating, marks it manual so the automatic job leaves it
// alone, and audits the agent/admin action.
func (a *API) applyRating(w http.ResponseWriter, u model.User, id int64, rating int) (any, error) {
	if rating < 0 || rating > 100 {
		return nil, fmt.Errorf("rating must be 0-100")
	}
	b, err := a.db.BookmarkByID(id)
	if err != nil {
		return nil, fmt.Errorf("bookmark not found")
	}
	if !a.mayWrite(u, b.UserID) {
		return nil, fmt.Errorf("forbidden")
	}
	b.Rating = int(rating)
	b.RatingManual = true
	if b.RatingSet == nil {
		r := b.Rating
		b.RatingSet = &r
	}
	if err := a.db.UpdateBookmark(&b); err != nil {
		return nil, err
	}
	_ = a.db.Audit(u.Username, "bookmark.rate", b.Title, util.JSON(map[string]int{"rating": int(rating)}), "")
	return map[string]any{"ok": true, "id": b.ID, "rating": b.Rating, "pinned": b.Pinned}, nil
}

func (a *API) applyPin(w http.ResponseWriter, u model.User, id int64, pin bool) (any, error) {
	b, err := a.db.BookmarkByID(id)
	if err != nil {
		return nil, fmt.Errorf("bookmark not found")
	}
	if !a.mayWrite(u, b.UserID) {
		return nil, fmt.Errorf("forbidden")
	}
	b.Pinned = pin
	b.PinnedSet = &pin
	if err := a.db.UpdateBookmark(&b); err != nil {
		return nil, err
	}
	_ = a.db.Audit(u.Username, "bookmark.pin", b.Title, util.JSON(map[string]bool{"pinned": pin}), "")
	return map[string]any{"ok": true, "id": b.ID, "rating": b.Rating, "pinned": b.Pinned}, nil
}

func (a *API) mcp(w http.ResponseWriter, r *http.Request) {
	u, ok := currentUser(w, r)
	if !ok {
		writeJSON(w, 200, map[string]any{"jsonrpc": "2.0", "error": map[string]any{"code": -32001, "message": "authentication required"}, "id": nil})
		return
	}
	var req rpcRequest
	if err := decode(r, &req); err != nil {
		writeJSON(w, 400, map[string]any{"error": err.Error()})
		return
	}
	var result any
	var err error
	switch req.Method {
	case "nav.list_bookmarks", "bookmarks/list":
		proj, e := a.db.ScopeProjection(u.ID, u.IsAdmin())
		result, err = proj.Bookmarks, e
	case "nav.search", "bookmarks/search":
		q := fmt.Sprint(req.Params["query"])
		proj, e := a.db.ScopeProjection(u.ID, u.IsAdmin())
		matched := []model.ResolvedBookmark{}
		for _, b := range proj.Bookmarks {
			if strings.Contains(strings.ToLower(b.Title+b.Description+b.URL), strings.ToLower(q)) {
				matched = append(matched, b)
			}
		}
		result, err = matched, e
	case "nav.add_bookmark", "bookmarks/create":
		var b model.Bookmark
		raw, _ := json.Marshal(req.Params)
		if e := json.Unmarshal(raw, &b); e != nil {
			err = e
			break
		}
		if _, e := util.SafeURL(b.URL); e != nil {
			err = e
			break
		}
		b.UserID = u.ID
		if b.Title == "" {
			b.Title = b.URL
		}
		e := a.db.CreateBookmark(&b)
		result, err = b, e
	case "nav.layout_set", "layout/set":
		raw, _ := json.Marshal(req.Params)
		var reqLayout struct {
			Scope string       `json:"scope"`
			Items []layoutItem `json:"items"`
		}
		if e := json.Unmarshal(raw, &reqLayout); e != nil {
			err = e
			break
		}
		uid := u.ID
		if reqLayout.Scope == "site" {
			if !u.IsAdmin() {
				err = fmt.Errorf("administrator only")
				break
			}
			uid = model.ScopeSite
		}
		err = a.saveLayout(reqLayout.Scope, uid, u.Username, util.ClientIP(r), reqLayout.Items)
		result = map[string]bool{"ok": err == nil}
	case "nav.check_link", "links/check":
		res := health.Probe(fmt.Sprint(req.Params["url"]), a.cfg.AllowLANProbe)
		result = res
	case "nav.set_rating", "bookmarks/set_rating":
		// Agent curation: set a manual rating on a bookmark. Manual ratings
		// are never overwritten by the automatic rating job.
		id := mcpID(req.Params["id"])
		rating := int(intFieldFromAny(req.Params["rating"]))
		res, e := a.applyRating(w, u, id, rating)
		result, err = res, e
	case "nav.set_pin", "bookmarks/set_pin":
		id := mcpID(req.Params["id"])
		pin := true
		if v, ok := req.Params["pin"]; ok {
			pin = mcpBool(v)
		}
		res, e := a.applyPin(w, u, id, pin)
		result, err = res, e
	case "nav.reorder", "bookmarks/reorder":
		// Bulk curation: [{id, rating?, pinned?}] in one call so an agent can
		// maintain a whole section without one round-trip per bookmark.
		ids := []int64{}
		if raw, e2 := json.Marshal(req.Params["ids"]); e2 == nil {
			type patch struct {
				ID     int64 `json:"id"`
				Rating *int  `json:"rating"`
				Pinned *bool `json:"pinned"`
			}
			var patches []patch
			if e2 := json.Unmarshal(raw, &patches); e2 == nil {
				applied := 0
				for _, p := range patches {
					if p.Rating != nil {
						if _, e3 := a.applyRating(w, u, p.ID, *p.Rating); e3 == nil {
							applied++
						}
						ids = append(ids, p.ID)
					}
					if p.Pinned != nil {
						if _, e3 := a.applyPin(w, u, p.ID, *p.Pinned); e3 == nil {
							applied++
						}
						ids = append(ids, p.ID)
					}
				}
				result = map[string]any{"applied": applied, "ids": ids}
			} else {
				err = e2
			}
		} else {
			err = fmt.Errorf("ids must be an array")
		}
	case "nav.stats", "stats/summary":
		clicks, e := a.db.ListClicks(util.Now()-30*86400, 10000, 0)
		byCountry := map[string]int{}
		for _, c := range clicks {
			byCountry[c.Country]++
		}
		result, err = map[string]any{"total": len(clicks), "by_country": byCountry}, e
	default:
		writeJSON(w, 200, map[string]any{"jsonrpc": "2.0", "error": map[string]any{"code": -32601, "message": "method not found"}, "id": req.ID})
		return
	}
	if err != nil {
		writeJSON(w, 200, map[string]any{"jsonrpc": "2.0", "error": map[string]any{"code": -32000, "message": err.Error()}, "id": req.ID})
		return
	}
	writeJSON(w, 200, map[string]any{"jsonrpc": "2.0", "result": result, "id": req.ID})
}

func (a *API) prompt(w http.ResponseWriter, r *http.Request) {
	issuer := a.db.Settings().Issuer
	if issuer == "" {
		issuer = a.cfg.Issuer
	}
	writeJSON(w, 200, map[string]any{
		"system_prompt": fmt.Sprintf(`You are the assistant for this Nav instance (%s).
Capabilities: list/search personal bookmarks, add bookmarks, check link availability, summarise click analytics, and maintain quality ratings / pins.
Tools: call POST %s/api/mcp/webhook with JSON-RPC 2.0 and one of these methods:
- nav.list_bookmarks  -> all bookmarks visible to the current token
- nav.search {query}  -> substring search over title/description/url
- nav.add_bookmark {url,title,description,group_ids,is_public}
- nav.check_link {url} -> HTTP probe result, redirect chain and error
- nav.stats           -> 30-day click totals grouped by country
- nav.layout_set {scope,items} -> arrange canvas cards (site scope requires admin)
- nav.set_rating {id,rating} -> set a manual rating 0-100 (never auto-overwritten; cards sort by rating desc within a group)
- nav.set_pin {id,pin}  -> pin a bookmark to the top of its groups (pin=true/false)
- nav.reorder {ids:[{id,rating,pinned},...]} -> bulk rate/pin several bookmarks in one call
Ratings: an automatic job scores unrated bookmarks daily from reachability + popularity + freshness; use set_rating / reorder to override or curate. Pinned items always come first.
Always confirm before creating or deleting anything. Respect privacy: never expose another user's private bookmarks.`, issuer, issuer),
		"endpoint": issuer + "/api/mcp/webhook",
		"methods":  []string{"nav.list_bookmarks", "nav.search", "nav.add_bookmark", "nav.check_link", "nav.stats", "nav.layout_set", "nav.set_rating", "nav.set_pin", "nav.reorder"},
	})
}

// ---------- job bodies ----------

func (a *API) RegisterJobs() {
	a.sched.Register("health-check", func() (string, error) {
		rows, err := a.db.Query("SELECT id,url FROM bookmarks WHERE last_checked_at<? OR last_checked_at=0", util.Now()-6*3600)
		if err != nil {
			return "", err
		}
		type pair struct {
			id  int64
			url string
		}
		pairs := []pair{}
		for rows.Next() {
			var p pair
			_ = rows.Scan(&p.id, &p.url)
			pairs = append(pairs, p)
		}
		rows.Close()
		ok, bad := 0, 0
		for _, p := range pairs {
			res := health.Probe(p.url, a.cfg.AllowLANProbe)
			status := res.Status
			if status == 0 {
				status = 599
			}
			_ = a.db.UpdateProbe(p.id, status, res.Error, util.Now())
			if res.OK {
				ok++
			} else {
				bad++
			}
		}
		return fmt.Sprintf("checked=%d ok=%d unreachable=%d", len(pairs), ok, bad), nil
	})
	a.sched.Register("meta-refresh", func() (string, error) {
		rows, err := a.db.Query("SELECT id,url,title,description,icon_url,metadata FROM bookmarks WHERE icon_mime='' OR title='' OR metadata='{}' LIMIT 100")
		if err != nil {
			return "", err
		}
		type item struct {
			id                               int64
			url, title, desc, icon, metadata string
		}
		items := []item{}
		for rows.Next() {
			var i item
			_ = rows.Scan(&i.id, &i.url, &i.title, &i.desc, &i.icon, &i.metadata)
			items = append(items, i)
		}
		rows.Close()
		count := 0
		for _, i := range items {
			info := meta.Fetch(i.url)
			b, err := a.db.BookmarkByID(i.id)
			if err != nil {
				continue
			}
			if info.Title != "" {
				b.Title = info.Title
			}
			if info.Description != "" {
				b.Description = info.Description
			}
			if info.IconURL != "" {
				b.IconURL = info.IconURL
			}
			b.Metadata = util.JSON(info)
			if err := a.db.UpdateBookmark(&b); err != nil {
				continue
			}
			icon, mime := meta.Icon(i.url, info)
			_ = a.db.UpdateIcon(i.id, icon, mime, b.IconURL)
			count++
		}
		return fmt.Sprintf("enriched=%d", count), nil
	})
	a.sched.Register("cleanup", func() (string, error) {
		res, err := a.db.Cleanup(a.cfg.AuditRetention)
		return util.JSON(res), err
	})
	a.sched.Register("backup", func() (string, error) {
		path, err := a.db.Backup()
		return path, err
	})
	a.sched.Register("auto-rate", func() (string, error) {
		// Refresh the automatic rating for every bookmark nobody curated by
		// hand. rating_manual=0 means "rule-owned": an admin edit or an agent
		// MCP call flips it to 1 and the job leaves those values alone.
		// Symlinks (source_id>0) inherit the source's rating at read time, so
		// their own rows are never scored.
		rows, err := a.db.Query("SELECT id, last_status, click_count, last_checked_at, source_id FROM bookmarks WHERE rating_manual=0 AND source_id=0")
		if err != nil {
			return "", err
		}
		type target struct {
			id, lastStatus, lastChecked, sourceID int64
			clicks                                int64
		}
		targets := []target{}
		for rows.Next() {
			var t target
			_ = rows.Scan(&t.id, &t.lastStatus, &t.clicks, &t.lastChecked, &t.sourceID)
			targets = append(targets, t)
		}
		rows.Close()
		now := util.Now()
		changed, top := 0, 0
		for _, t := range targets {
			s := model.ComputeRating(int(t.lastStatus), t.clicks, t.lastChecked, now)
			if s > top {
				top = s
			}
			if _, err := a.db.Exec("UPDATE bookmarks SET rating=? WHERE id=? AND rating<>?", s, t.id, s); err == nil {
				changed++
			}
		}
		return fmt.Sprintf("scored=%d changed=%d top=%d", len(targets), changed, top), nil
	})
}

// SortedCountries is used by the frontend report view.
func SortedCountries(m map[string]int) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return m[keys[i]] > m[keys[j]] })
	return keys
}
