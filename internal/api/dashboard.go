package api

import (
	"database/sql"
	"net/http"
	"net/url"
	"strings"
)

type DashboardDesktop struct {
	ID        int64  `json:"id"`
	UserID    int64  `json:"user_id"`
	Name      string `json:"name"`
	SortOrder int    `json:"sort_order"`
	IsDefault bool   `json:"is_default"`
	IsLocked  bool   `json:"is_locked"`
	ItemCount int    `json:"item_count"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`
}

type DashboardItemEndpoint struct {
	ID             int64  `json:"id"`
	URL            string `json:"url"`
	Label          string `json:"label"`
	Note           string `json:"note"`
	Icon           string `json:"icon"`
	IsDefault      bool   `json:"is_default"`
	SortOrder      int    `json:"sort_order"`
	HealthStatus   string `json:"health_status,omitempty"`
	HealthCode     *int   `json:"health_code,omitempty"`
	LatencyMS      *int   `json:"latency_ms,omitempty"`
	BookmarkLinkID *int64 `json:"bookmark_link_id,omitempty"`
}

type DashboardItem struct {
	ID           int64                   `json:"id"`
	UserID       int64                   `json:"user_id"`
	DesktopID    int64                   `json:"desktop_id"`
	BookmarkID   *int64                  `json:"bookmark_id"`
	Title        string                  `json:"title"`
	URL          string                  `json:"url"`
	Subtitle     string                  `json:"subtitle"`
	IconURL      string                  `json:"icon_url"`
	TileStyle    string                  `json:"tile_style"`
	SortOrder    int                     `json:"sort_order"`
	OpenInNewTab bool                    `json:"open_in_new_tab"`
	IsLocked     bool                    `json:"is_locked"`
	Links        []DashboardItemEndpoint `json:"links"`
	HealthStatus string                  `json:"health_status,omitempty"`
	CreatedAt    string                  `json:"created_at"`
	UpdatedAt    string                  `json:"updated_at"`
}

type DashboardSettings struct {
	WallpaperPreset string `json:"wallpaper_preset"`
	WallpaperURL    string `json:"wallpaper_url"`
	WallpaperDim    int    `json:"wallpaper_dim"`
	WallpaperBlur   int    `json:"wallpaper_blur"`
	CardPalette     string `json:"card_palette"`
	Columns         int    `json:"columns"`
	ShowSearch      bool   `json:"show_search"`
	ShowClock       bool   `json:"show_clock"`
	CardDensity     string `json:"card_density"`
	ShortcutsJSON   string `json:"shortcuts_json"`
}

func defaultDashboardSettings() DashboardSettings {
	return DashboardSettings{
		WallpaperPreset: "system_theme",
		WallpaperURL:    "",
		WallpaperDim:    28,
		WallpaperBlur:   0,
		CardPalette:     "auto",
		Columns:         4,
		ShowSearch:      true,
		ShowClock:       false,
		CardDensity:     "comfortable",
		ShortcutsJSON:   "",
	}
}

func (s *Server) getDashboardSettings(userID int64) DashboardSettings {
	def := defaultDashboardSettings()
	var ds DashboardSettings
	var showSearch, showClock int
	err := s.store.SQL.QueryRow(
		`SELECT wallpaper_preset, wallpaper_url, wallpaper_dim, wallpaper_blur, card_palette, columns, show_search, show_clock, card_density, shortcuts_json
		 FROM dashboard_settings WHERE user_id = ?`, userID,
	).Scan(
		&ds.WallpaperPreset, &ds.WallpaperURL, &ds.WallpaperDim, &ds.WallpaperBlur,
		&ds.CardPalette, &ds.Columns, &showSearch, &showClock, &ds.CardDensity, &ds.ShortcutsJSON,
	)
	if err != nil {
		return def
	}
	ds.ShowSearch = showSearch != 0
	ds.ShowClock = showClock != 0
	if ds.WallpaperPreset == "" {
		ds.WallpaperPreset = def.WallpaperPreset
	}
	if ds.CardPalette == "" {
		ds.CardPalette = def.CardPalette
	}
	if ds.Columns < 2 || ds.Columns > 8 {
		ds.Columns = 4
	}
	if ds.CardDensity != "compact" {
		ds.CardDensity = "comfortable"
	}
	return ds
}

func (s *Server) ensureDefaultDesktop(userID int64) []DashboardDesktop {
	desktops := s.listDesktopsRaw(userID)
	if len(desktops) > 0 {
		hasDef := false
		for _, d := range desktops {
			if d.IsDefault {
				hasDef = true
				break
			}
		}
		if !hasDef {
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_default = 1 WHERE id = ?`, desktops[0].ID)
				return e
			})
			desktops[0].IsDefault = true
		}
		return desktops
	}

	now := nowISO()
	var createdID int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO dashboard_desktops (user_id, name, sort_order, is_default, created_at, updated_at) VALUES (?, '主桌面', 1, 1, ?, ?)`,
			userID, now, now,
		)
		if e != nil {
			return e
		}
		createdID, _ = res.LastInsertId()
		return nil
	})
	if createdID > 0 {
		return s.listDesktopsRaw(userID)
	}
	return []DashboardDesktop{}
}

func (s *Server) listDesktopsRaw(userID int64) []DashboardDesktop {
	rows, err := s.store.SQL.Query(
		`SELECT d.id, d.user_id, d.name, d.sort_order, d.is_default, d.is_locked,
		        (SELECT COUNT(*) FROM dashboard_items i WHERE i.desktop_id = d.id) as item_count,
		        d.created_at, d.updated_at
		 FROM dashboard_desktops d WHERE d.user_id = ? ORDER BY d.sort_order ASC, d.id ASC`,
		userID,
	)
	if err != nil {
		return []DashboardDesktop{}
	}
	defer rows.Close()
	out := make([]DashboardDesktop, 0)
	for rows.Next() {
		var d DashboardDesktop
		var isDef, isLock int
		if rows.Scan(&d.ID, &d.UserID, &d.Name, &d.SortOrder, &isDef, &isLock, &d.ItemCount, &d.CreatedAt, &d.UpdatedAt) == nil {
			d.IsDefault = isDef != 0
			d.IsLocked = isLock != 0
			out = append(out, d)
		}
	}
	return out
}

func (s *Server) batchDashboardItemLinks(itemIDs []int64) map[int64][]DashboardItemEndpoint {
	res := make(map[int64][]DashboardItemEndpoint, len(itemIDs))
	if len(itemIDs) == 0 {
		return res
	}
	ph, args := buildInPlaceholders(itemIDs)
	rows, err := s.store.SQL.Query(
		`SELECT dashboard_item_id, id, url, label, note, icon, is_default, sort_order
		 FROM dashboard_item_links WHERE dashboard_item_id IN (`+ph+`) ORDER BY is_default DESC, sort_order ASC, id ASC`,
		args...,
	)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var itemID int64
		var ep DashboardItemEndpoint
		var isDef int
		if rows.Scan(&itemID, &ep.ID, &ep.URL, &ep.Label, &ep.Note, &ep.Icon, &isDef, &ep.SortOrder) == nil {
			ep.IsDefault = isDef != 0
			res[itemID] = append(res[itemID], ep)
		}
	}
	return res
}

func (s *Server) listDashboardItems(userID int64) []DashboardItem {
	rows, err := s.store.SQL.Query(
		`SELECT id, user_id, desktop_id, bookmark_id, title, url, subtitle, icon_url, tile_style, sort_order, open_in_new_tab, is_locked, created_at, updated_at
		 FROM dashboard_items WHERE user_id = ? ORDER BY sort_order ASC, id ASC`,
		userID,
	)
	if err != nil {
		return []DashboardItem{}
	}
	defer rows.Close()

	out := make([]DashboardItem, 0)
	for rows.Next() {
		var it DashboardItem
		var bmID sql.NullInt64
		var newTab, isLock int
		if rows.Scan(
			&it.ID, &it.UserID, &it.DesktopID, &bmID, &it.Title, &it.URL, &it.Subtitle,
			&it.IconURL, &it.TileStyle, &it.SortOrder, &newTab, &isLock, &it.CreatedAt, &it.UpdatedAt,
		) == nil {
			if bmID.Valid {
				v := bmID.Int64
				it.BookmarkID = &v
			}
			it.OpenInNewTab = newTab != 0
			it.IsLocked = isLock != 0
			if it.TileStyle == "" {
				it.TileStyle = "auto"
			}
			if it.IconURL == "" {
				it.IconURL = generateInitialIconURI(it.Title)
			}
			out = append(out, it)
		}
	}
	_ = rows.Close()

	if len(out) == 0 {
		return out
	}

	// Batch load linked bookmarks, bookmark endpoints, and standalone dashboard item endpoints in O(1) queries.
	bmIDSet := make(map[int64]struct{})
	standaloneIDs := make([]int64, 0, len(out))
	for i := range out {
		if out[i].BookmarkID != nil {
			bmIDSet[*out[i].BookmarkID] = struct{}{}
		} else {
			standaloneIDs = append(standaloneIDs, out[i].ID)
		}
	}
	bmIDs := make([]int64, 0, len(bmIDSet))
	for id := range bmIDSet {
		bmIDs = append(bmIDs, id)
	}

	bmMap := s.batchRawBookmarks(bmIDs)
	linkTargetSet := make(map[int64]struct{}, len(bmMap))
	for _, bm := range bmMap {
		if bm.SourceID != nil {
			linkTargetSet[*bm.SourceID] = struct{}{}
		} else {
			linkTargetSet[bm.ID] = struct{}{}
		}
	}
	linkTargetIDs := make([]int64, 0, len(linkTargetSet))
	for id := range linkTargetSet {
		linkTargetIDs = append(linkTargetIDs, id)
	}
	bmLinksMap := s.batchBookmarkLinks(linkTargetIDs)
	itemLinksMap := s.batchDashboardItemLinks(standaloneIDs)

	for i := range out {
		it := &out[i]
		if it.BookmarkID != nil {
			if bm, ok := bmMap[*it.BookmarkID]; ok {
				it.HealthStatus = bm.HealthStatus
				targetID := bm.ID
				if bm.SourceID != nil {
					targetID = *bm.SourceID
				}
				srcLinks := bmLinksMap[targetID]
				if len(srcLinks) == 0 && bm.URL != "" {
					srcLinks = []BookmarkEndpoint{{
						ID:        targetID * -1,
						URL:       bm.URL,
						Icon:      "number",
						IsDefault: true,
						SortOrder: 1,
					}}
				}
				eps := make([]DashboardItemEndpoint, 0, len(srcLinks))
				for _, l := range srcLinks {
					lid := l.ID
					eps = append(eps, DashboardItemEndpoint{
						ID:             l.ID,
						URL:            l.URL,
						Label:          l.Label,
						Note:           l.Note,
						Icon:           l.Icon,
						IsDefault:      l.IsDefault,
						SortOrder:      l.SortOrder,
						HealthStatus:   l.HealthStatus,
						HealthCode:     l.HealthCode,
						LatencyMS:      l.LatencyMS,
						BookmarkLinkID: &lid,
					})
				}
				it.Links = eps
				continue
			}
		}
		if eps, ok := itemLinksMap[it.ID]; ok && len(eps) > 0 {
			it.Links = eps
		} else if it.URL != "" {
			it.Links = []DashboardItemEndpoint{{
				ID:        it.ID * -1,
				URL:       it.URL,
				Icon:      "number",
				IsDefault: true,
				SortOrder: 1,
			}}
		} else {
			it.Links = []DashboardItemEndpoint{}
		}
	}
	return out
}

func (s *Server) listDashboardItemLinks(itemID int64, fallbackURL string) []DashboardItemEndpoint {
	rows, err := s.store.SQL.Query(
		`SELECT id, url, label, note, icon, is_default, sort_order
		 FROM dashboard_item_links WHERE dashboard_item_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC`,
		itemID,
	)
	if err != nil {
		return []DashboardItemEndpoint{}
	}
	defer rows.Close()
	out := make([]DashboardItemEndpoint, 0)
	for rows.Next() {
		var ep DashboardItemEndpoint
		var isDef int
		if rows.Scan(&ep.ID, &ep.URL, &ep.Label, &ep.Note, &ep.Icon, &isDef, &ep.SortOrder) == nil {
			ep.IsDefault = isDef != 0
			out = append(out, ep)
		}
	}
	if len(out) == 0 && fallbackURL != "" {
		out = append(out, DashboardItemEndpoint{
			ID:        itemID * -1,
			URL:       fallbackURL,
			Icon:      "number",
			IsDefault: true,
			SortOrder: 1,
		})
	}
	return out
}

func (s *Server) syncDashboardItemLinks(itemID int64, primaryURL string, inputs []BookmarkEndpointInput) error {
	now := nowISO()
	clean := make([]BookmarkEndpointInput, 0, len(inputs))
	for _, in := range inputs {
		u := strings.TrimSpace(in.URL)
		if isValidHTTPURL(u) {
			in.URL = u
			clean = append(clean, in)
		}
	}
	if len(clean) == 0 && isValidHTTPURL(primaryURL) {
		clean = append(clean, BookmarkEndpointInput{URL: primaryURL, Icon: "number", IsDefault: true})
	}
	if len(clean) == 0 {
		return nil
	}
	hasDef := false
	for _, c := range clean {
		if c.IsDefault {
			hasDef = true
			break
		}
	}
	if !hasDef {
		clean[0].IsDefault = true
	}

	_, _ = s.store.SQL.Exec(`DELETE FROM dashboard_item_links WHERE dashboard_item_id = ?`, itemID)
	for i, ep := range clean {
		defInt := 0
		if ep.IsDefault {
			defInt = 1
		}
		_, err := s.store.SQL.Exec(
			`INSERT INTO dashboard_item_links (dashboard_item_id, url, canonical_url, label, note, icon, is_default, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			itemID, ep.URL, canonicalizeURL(ep.URL), strings.TrimSpace(ep.Label), strings.TrimSpace(ep.Note),
			normalizeEndpointIcon(ep.Icon), defInt, i+1, now, now,
		)
		if err != nil {
			return err
		}
	}
	return nil
}

// ============================================================
// DASHBOARD HTTP HANDLERS
// ============================================================

func (s *Server) handleGetDashboard(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	if ctx.User == nil {
		// Guest read-only desktop built from top public site bookmarks
		siteBms := s.listBookmarks(0, true)
		now := nowISO()
		guestDesktop := DashboardDesktop{
			ID:        1,
			UserID:    0,
			Name:      "Home Dashboard",
			SortOrder: 1,
			IsDefault: true,
			ItemCount: len(siteBms),
			CreatedAt: now,
			UpdatedAt: now,
		}
		items := make([]DashboardItem, 0, len(siteBms))
		for idx, bm := range siteBms {
			if idx >= 24 {
				break
			}
			bid := bm.ID
			eps := make([]DashboardItemEndpoint, 0, len(bm.Links))
			for _, l := range bm.Links {
				lid := l.ID
				eps = append(eps, DashboardItemEndpoint{
					ID:             l.ID,
					URL:            l.URL,
					Label:          l.Label,
					Note:           l.Note,
					Icon:           l.Icon,
					IsDefault:      l.IsDefault,
					SortOrder:      l.SortOrder,
					HealthStatus:   l.HealthStatus,
					BookmarkLinkID: &lid,
				})
			}
			items = append(items, DashboardItem{
				ID:           bm.ID,
				UserID:       0,
				DesktopID:    1,
				BookmarkID:   &bid,
				Title:        bm.Title,
				URL:          bm.URL,
				Subtitle:     bm.Description,
				IconURL:      bm.IconURL,
				TileStyle:    "auto",
				SortOrder:    idx + 1,
				OpenInNewTab: true,
				Links:        eps,
				HealthStatus: bm.HealthStatus,
				CreatedAt:    bm.CreatedAt,
				UpdatedAt:    bm.UpdatedAt,
			})
		}
		guestDesktop.ItemCount = len(items)
		writeJSON(w, http.StatusOK, map[string]any{
			"desktops":          []DashboardDesktop{guestDesktop},
			"active_desktop_id": 1,
			"items":             items,
			"settings":          defaultDashboardSettings(),
			"is_default":        true,
			"read_only":         true,
		})
		return
	}

	desktops := s.ensureDefaultDesktop(ctx.User.ID)
	items := s.listDashboardItems(ctx.User.ID)
	settings := s.getDashboardSettings(ctx.User.ID)
	var activeID int64
	for _, d := range desktops {
		if d.IsDefault {
			activeID = d.ID
			break
		}
	}
	if activeID == 0 && len(desktops) > 0 {
		activeID = desktops[0].ID
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"desktops":          desktops,
		"active_desktop_id": activeID,
		"items":             items,
		"settings":          settings,
		"is_default":        ctx.User.HomepageTemplate == "desktop",
		"read_only":         false,
	})
}

func (s *Server) handleCreateDesktop(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Name      string `json:"name"`
		IsDefault bool   `json:"is_default"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > 32 {
		writeErr(w, http.StatusBadRequest, "桌面名称需为 1-32 个字符")
		return
	}
	existing := s.ensureDefaultDesktop(ctx.User.ID)
	if len(existing) >= 12 {
		writeErr(w, http.StatusBadRequest, "最多可创建 12 个自定义桌面")
		return
	}
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		if req.IsDefault {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_default = 0 WHERE user_id = ?`, ctx.User.ID)
		}
		defInt := 0
		if req.IsDefault {
			defInt = 1
		}
		res, e := s.store.SQL.Exec(
			`INSERT INTO dashboard_desktops (user_id, name, sort_order, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
			ctx.User.ID, name, len(existing)+1, defInt, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create desktop")
		return
	}
	desktops := s.listDesktopsRaw(ctx.User.ID)
	var created DashboardDesktop
	for _, d := range desktops {
		if d.ID == newID {
			created = d
			break
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{"desktop": created, "desktops": desktops})
}

func (s *Server) handleUpdateDesktop(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid desktop ID")
		return
	}
	var req struct {
		Name      *string `json:"name"`
		IsDefault *bool   `json:"is_default"`
		IsLocked  *bool   `json:"is_locked"`
		SortOrder *int    `json:"sort_order"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?`, strings.TrimSpace(*req.Name), now, id, ctx.User.ID)
		}
		if req.IsDefault != nil && *req.IsDefault {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_default = 0 WHERE user_id = ?`, ctx.User.ID)
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_default = 1, updated_at = ? WHERE id = ? AND user_id = ?`, now, id, ctx.User.ID)
		}
		if req.IsLocked != nil {
			lockInt := 0
			if *req.IsLocked {
				lockInt = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_locked = ?, updated_at = ? WHERE id = ? AND user_id = ?`, lockInt, now, id, ctx.User.ID)
		}
		if req.SortOrder != nil {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?`, *req.SortOrder, now, id, ctx.User.ID)
		}
		return nil
	})
	desktops := s.listDesktopsRaw(ctx.User.ID)
	var updated DashboardDesktop
	for _, d := range desktops {
		if d.ID == id {
			updated = d
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"desktop": updated, "desktops": desktops})
}

func (s *Server) handleDeleteDesktop(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid desktop ID")
		return
	}
	desktops := s.ensureDefaultDesktop(ctx.User.ID)
	if len(desktops) <= 1 {
		writeErr(w, http.StatusBadRequest, "至少保留 1 个桌面，无法删除最后一个桌面")
		return
	}
	for _, d := range desktops {
		if d.ID == id && d.IsLocked {
			writeErr(w, http.StatusForbidden, "该桌面已锁定禁止删除，请先解锁")
			return
		}
	}
	var lockedItemCount int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM dashboard_items WHERE desktop_id = ? AND user_id = ? AND is_locked = 1`, id, ctx.User.ID).Scan(&lockedItemCount)
	if lockedItemCount > 0 {
		writeErr(w, http.StatusForbidden, "该桌面内包含已锁定的卡片，请先解锁后再删除桌面")
		return
	}
	var fallbackID int64
	for _, d := range desktops {
		if d.ID != id {
			fallbackID = d.ID
			break
		}
	}
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET desktop_id = ? WHERE desktop_id = ? AND user_id = ?`, fallbackID, id, ctx.User.ID)
		_, e := s.store.SQL.Exec(`DELETE FROM dashboard_desktops WHERE id = ? AND user_id = ?`, id, ctx.User.ID)
		return e
	})
	nextDesktops := s.ensureDefaultDesktop(ctx.User.ID)
	items := s.listDashboardItems(ctx.User.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"desktops":          nextDesktops,
		"items":             items,
		"active_desktop_id": fallbackID,
	})
}

func (s *Server) handleCreateDashboardItem(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		DesktopID    *int64                  `json:"desktop_id"`
		Title        string                  `json:"title"`
		URL          string                  `json:"url"`
		Links        []BookmarkEndpointInput `json:"links"`
		Subtitle     string                  `json:"subtitle"`
		IconURL      string                  `json:"icon_url"`
		IconSVG      string                  `json:"icon_svg"`
		TileStyle    string                  `json:"tile_style"`
		OpenInNewTab *bool                   `json:"open_in_new_tab"`
		IsLocked     bool                    `json:"is_locked"`
	}
	if err := decodeJSON(r, &req, 256*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	rawURL := strings.TrimSpace(req.URL)
	if rawURL == "" && len(req.Links) > 0 {
		rawURL = strings.TrimSpace(req.Links[0].URL)
	}
	if !isValidHTTPURL(rawURL) {
		writeErr(w, http.StatusBadRequest, "Only valid http/https URLs are allowed")
		return
	}
	title := strings.TrimSpace(req.Title)
	if title == "" {
		if u, err := url.Parse(rawURL); err == nil && u.Hostname() != "" {
			title = u.Hostname()
		} else {
			title = rawURL
		}
	}
	desktops := s.ensureDefaultDesktop(ctx.User.ID)
	desktopID := desktops[0].ID
	if req.DesktopID != nil && *req.DesktopID > 0 {
		for _, d := range desktops {
			if d.ID == *req.DesktopID {
				desktopID = d.ID
				break
			}
		}
	}
	tileStyle := strings.TrimSpace(req.TileStyle)
	if tileStyle == "" {
		tileStyle = "auto"
	}
	newTab := 1
	if req.OpenInNewTab != nil && !*req.OpenInNewTab {
		newTab = 0
	}
	isLock := 0
	if req.IsLocked {
		isLock = 1
	}
	iconURL, iconErr := resolveIconInput(req.IconURL, req.IconSVG, title)
	if iconErr != nil {
		writeErr(w, http.StatusBadRequest, iconErr.Error())
		return
	}
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO dashboard_items (desktop_id, user_id, title, url, canonical_url, subtitle, icon_url, tile_style, open_in_new_tab, is_locked, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 999, ?, ?)`,
			desktopID, ctx.User.ID, title, rawURL, canonicalizeURL(rawURL), strings.TrimSpace(req.Subtitle), iconURL, tileStyle, newTab, isLock, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return s.syncDashboardItemLinks(newID, rawURL, req.Links)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create dashboard item")
		return
	}
	items := s.listDashboardItems(ctx.User.ID)
	var created DashboardItem
	for _, it := range items {
		if it.ID == newID {
			created = it
			break
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item":     created,
		"desktops": s.listDesktopsRaw(ctx.User.ID),
	})
}

func (s *Server) handleAddDashboardFromBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		BookmarkID int64  `json:"bookmark_id"`
		DesktopID  *int64 `json:"desktop_id"`
		TileStyle  string `json:"tile_style"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil || req.BookmarkID <= 0 {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark_id")
		return
	}
	bm, err := s.getRawBookmark(req.BookmarkID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	desktops := s.ensureDefaultDesktop(ctx.User.ID)
	desktopID := desktops[0].ID
	for _, d := range desktops {
		if d.IsDefault {
			desktopID = d.ID
			break
		}
	}
	if req.DesktopID != nil && *req.DesktopID > 0 {
		found := false
		for _, d := range desktops {
			if d.ID == *req.DesktopID {
				desktopID = d.ID
				found = true
				break
			}
		}
		if !found {
			writeErr(w, http.StatusNotFound, "目标桌面不存在")
			return
		}
	}

	// Deduplicate within the target desktop
	existingItems := s.listDashboardItems(ctx.User.ID)
	for _, it := range existingItems {
		if it.DesktopID == desktopID && ((it.BookmarkID != nil && *it.BookmarkID == bm.ID) || canonicalizeURL(it.URL) == bm.CanonicalURL) {
			writeJSON(w, http.StatusOK, map[string]any{
				"item":         it,
				"deduplicated": true,
				"desktops":     s.listDesktopsRaw(ctx.User.ID),
			})
			return
		}
	}

	style := strings.TrimSpace(req.TileStyle)
	if style == "" {
		style = "auto"
	}
	now := nowISO()
	var newID int64
	_ = s.store.WithWriteLock(func() error {
		var maxOrder int
		_ = s.store.SQL.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) FROM dashboard_items WHERE user_id = ? AND desktop_id = ?`, ctx.User.ID, desktopID).Scan(&maxOrder)
		res, e := s.store.SQL.Exec(
			`INSERT INTO dashboard_items (desktop_id, user_id, bookmark_id, title, url, canonical_url, subtitle, icon_url, tile_style, open_in_new_tab, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
			desktopID, ctx.User.ID, bm.ID, bm.Title, bm.URL, bm.CanonicalURL, bm.Description, bm.IconURL, style, maxOrder+1, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	items := s.listDashboardItems(ctx.User.ID)
	var created DashboardItem
	for _, it := range items {
		if it.ID == newID {
			created = it
			break
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item":         created,
		"deduplicated": false,
		"desktops":     s.listDesktopsRaw(ctx.User.ID),
	})
}

func (s *Server) handleUpdateDashboardItem(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid item ID")
		return
	}
	var req struct {
		DesktopID    *int64                  `json:"desktop_id"`
		Title        *string                 `json:"title"`
		URL          *string                 `json:"url"`
		Links        []BookmarkEndpointInput `json:"links"`
		Subtitle     *string                 `json:"subtitle"`
		IconURL      *string                 `json:"icon_url"`
		IconSVG      *string                 `json:"icon_svg"`
		TileStyle    *string                 `json:"tile_style"`
		OpenInNewTab *bool                   `json:"open_in_new_tab"`
		IsLocked     *bool                   `json:"is_locked"`
	}
	if err := decodeJSON(r, &req, 256*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	if req.DesktopID != nil && *req.DesktopID > 0 {
		var ownedCount int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM dashboard_desktops WHERE id = ? AND user_id = ?`, *req.DesktopID, ctx.User.ID).Scan(&ownedCount)
		if ownedCount == 0 {
			writeErr(w, http.StatusNotFound, "目标桌面不存在或无权访问")
			return
		}
	}
	var resolvedIcon *string
	if req.IconSVG != nil && strings.TrimSpace(*req.IconSVG) != "" {
		safeURI, svgErr := sanitizeSVGIcon(*req.IconSVG)
		if svgErr != nil {
			writeErr(w, http.StatusBadRequest, svgErr.Error())
			return
		}
		resolvedIcon = &safeURI
	} else if req.IconURL != nil {
		safeURI, iconErr := resolveIconInput(*req.IconURL, "", "")
		if iconErr != nil {
			writeErr(w, http.StatusBadRequest, iconErr.Error())
			return
		}
		resolvedIcon = &safeURI
	}

	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		if req.DesktopID != nil && *req.DesktopID > 0 {
			var curDesktopID int64
			_ = s.store.SQL.QueryRow(`SELECT desktop_id FROM dashboard_items WHERE id = ? AND user_id = ?`, id, ctx.User.ID).Scan(&curDesktopID)
			if curDesktopID != *req.DesktopID {
				var maxOrder int
				_ = s.store.SQL.QueryRow(`SELECT COALESCE(MAX(sort_order), 0) FROM dashboard_items WHERE user_id = ? AND desktop_id = ?`, ctx.User.ID, *req.DesktopID).Scan(&maxOrder)
				_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET desktop_id = ?, sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?`, *req.DesktopID, maxOrder+1, now, id, ctx.User.ID)
			}
		}
		if req.Title != nil && strings.TrimSpace(*req.Title) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?`, strings.TrimSpace(*req.Title), now, id, ctx.User.ID)
		}
		if req.URL != nil && isValidHTTPURL(*req.URL) {
			u := strings.TrimSpace(*req.URL)
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET url = ?, canonical_url = ?, updated_at = ? WHERE id = ? AND user_id = ?`, u, canonicalizeURL(u), now, id, ctx.User.ID)
		}
		if req.Subtitle != nil {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET subtitle = ?, updated_at = ? WHERE id = ? AND user_id = ?`, strings.TrimSpace(*req.Subtitle), now, id, ctx.User.ID)
		}
		if resolvedIcon != nil {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET icon_url = ?, updated_at = ? WHERE id = ? AND user_id = ?`, *resolvedIcon, now, id, ctx.User.ID)
		}
		if req.TileStyle != nil {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET tile_style = ?, updated_at = ? WHERE id = ? AND user_id = ?`, strings.TrimSpace(*req.TileStyle), now, id, ctx.User.ID)
		}
		if req.OpenInNewTab != nil {
			v := 0
			if *req.OpenInNewTab {
				v = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET open_in_new_tab = ?, updated_at = ? WHERE id = ? AND user_id = ?`, v, now, id, ctx.User.ID)
		}
		if req.IsLocked != nil {
			v := 0
			if *req.IsLocked {
				v = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET is_locked = ?, updated_at = ? WHERE id = ? AND user_id = ?`, v, now, id, ctx.User.ID)
		}
		if len(req.Links) > 0 {
			primary := req.Links[0].URL
			for _, l := range req.Links {
				if l.IsDefault && isValidHTTPURL(l.URL) {
					primary = l.URL
					break
				}
			}
			if isValidHTTPURL(primary) {
				_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET bookmark_id = NULL, url = ?, canonical_url = ?, updated_at = ? WHERE id = ? AND user_id = ?`, primary, canonicalizeURL(primary), now, id, ctx.User.ID)
				_ = s.syncDashboardItemLinks(id, primary, req.Links)
			}
		}
		return nil
	})
	items := s.listDashboardItems(ctx.User.ID)
	var updated DashboardItem
	for _, it := range items {
		if it.ID == id {
			updated = it
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item":     updated,
		"desktops": s.listDesktopsRaw(ctx.User.ID),
	})
}

func (s *Server) handleSetDashboardItemLock(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid item ID")
		return
	}
	var req struct {
		IsLocked bool `json:"is_locked"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	lockInt := 0
	if req.IsLocked {
		lockInt = 1
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE dashboard_items SET is_locked = ?, updated_at = ? WHERE id = ? AND user_id = ?`, lockInt, nowISO(), id, ctx.User.ID)
		return e
	})
	items := s.listDashboardItems(ctx.User.ID)
	var updated DashboardItem
	for _, it := range items {
		if it.ID == id {
			updated = it
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": updated})
}

func (s *Server) handleSetDashboardItemIcon(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid item ID")
		return
	}
	var req struct {
		IconURL string `json:"icon_url"`
		IconSVG string `json:"icon_svg"`
	}
	if err := decodeJSON(r, &req, 128*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	safeURI, iconErr := resolveIconInput(req.IconURL, req.IconSVG, "")
	if iconErr != nil || safeURI == "" {
		msg := "请提供有效的图标地址或 SVG 代码"
		if iconErr != nil {
			msg = iconErr.Error()
		}
		writeErr(w, http.StatusBadRequest, msg)
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE dashboard_items SET icon_url = ?, updated_at = ? WHERE id = ? AND user_id = ?`, safeURI, nowISO(), id, ctx.User.ID)
		return e
	})
	items := s.listDashboardItems(ctx.User.ID)
	var updated DashboardItem
	for _, it := range items {
		if it.ID == id {
			updated = it
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": updated})
}

func (s *Server) handleDeleteDashboardItem(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid item ID")
		return
	}
	var isLocked int
	if err := s.store.SQL.QueryRow(`SELECT is_locked FROM dashboard_items WHERE id = ? AND user_id = ?`, id, ctx.User.ID).Scan(&isLocked); err != nil {
		writeErr(w, http.StatusNotFound, "Card not found")
		return
	}
	if isLocked != 0 {
		writeErr(w, http.StatusForbidden, "该卡片已锁定禁止删除，请先解锁")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM dashboard_item_links WHERE dashboard_item_id = ?`, id)
		_, e := s.store.SQL.Exec(`DELETE FROM dashboard_items WHERE id = ? AND user_id = ?`, id, ctx.User.ID)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"desktops": s.listDesktopsRaw(ctx.User.ID),
	})
}

func (s *Server) handleReorderDashboard(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		OrderedIDs []int64 `json:"ordered_ids"`
		IDs        []int64 `json:"ids"`
		DesktopID  *int64  `json:"desktop_id"`
	}
	if err := decodeJSON(r, &req, 65536); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	ids := req.OrderedIDs
	if len(ids) == 0 {
		ids = req.IDs
	}
	if len(ids) == 0 {
		writeErr(w, http.StatusBadRequest, "ordered_ids or ids is required")
		return
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		for idx, id := range ids {
			if req.DesktopID != nil && *req.DesktopID > 0 {
				_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ? AND desktop_id = ?`, idx+1, now, id, ctx.User.ID, *req.DesktopID)
			} else {
				_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?`, idx+1, now, id, ctx.User.ID)
			}
		}
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": s.listDashboardItems(ctx.User.ID)})
}

func (s *Server) handleUpdateDashboardSettings(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		WallpaperPreset   *string `json:"wallpaper_preset"`
		WallpaperURL      *string `json:"wallpaper_url"`
		WallpaperDim      *int    `json:"wallpaper_dim"`
		WallpaperBlur     *int    `json:"wallpaper_blur"`
		CardPalette       *string `json:"card_palette"`
		Columns           *int    `json:"columns"`
		ShowSearch        *bool   `json:"show_search"`
		ShowClock         *bool   `json:"show_clock"`
		CardDensity       *string `json:"card_density"`
		ShortcutsJSON     *string `json:"shortcuts_json"`
		SetAsDefault      *bool   `json:"set_as_default"`
		ApplyPaletteToAll bool    `json:"apply_palette_to_all"`
		ResetTileStyles   bool    `json:"reset_tile_styles"`
	}
	if err := decodeJSON(r, &req, 4*1024*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	cur := s.getDashboardSettings(ctx.User.ID)
	if req.WallpaperPreset != nil {
		cur.WallpaperPreset = *req.WallpaperPreset
	}
	if req.WallpaperURL != nil {
		cur.WallpaperURL = *req.WallpaperURL
	}
	if req.WallpaperDim != nil {
		v := *req.WallpaperDim
		if v < 0 {
			v = 0
		}
		if v > 80 {
			v = 80
		}
		cur.WallpaperDim = v
	}
	if req.WallpaperBlur != nil {
		v := *req.WallpaperBlur
		if v < 0 {
			v = 0
		}
		if v > 24 {
			v = 24
		}
		cur.WallpaperBlur = v
	}
	if req.CardPalette != nil {
		cur.CardPalette = *req.CardPalette
	}
	if req.Columns != nil && *req.Columns >= 2 && *req.Columns <= 8 {
		cur.Columns = *req.Columns
	}
	if req.ShowSearch != nil {
		cur.ShowSearch = *req.ShowSearch
	}
	if req.ShowClock != nil {
		cur.ShowClock = *req.ShowClock
	}
	if req.CardDensity != nil && (*req.CardDensity == "comfortable" || *req.CardDensity == "compact") {
		cur.CardDensity = *req.CardDensity
	}
	if req.ShortcutsJSON != nil && len(*req.ShortcutsJSON) <= 4000 {
		cur.ShortcutsJSON = *req.ShortcutsJSON
	}

	ssInt, scInt := 0, 0
	if cur.ShowSearch {
		ssInt = 1
	}
	if cur.ShowClock {
		scInt = 1
	}
	now := nowISO()
	shouldResetTiles := req.ResetTileStyles || req.ApplyPaletteToAll
	_ = s.store.WithWriteLock(func() error {
		if s.store.Driver == "mysql" {
			_, _ = s.store.SQL.Exec(
				`INSERT INTO dashboard_settings (user_id, wallpaper_preset, wallpaper_url, wallpaper_dim, wallpaper_blur, card_palette, columns, show_search, show_clock, card_density, shortcuts_json, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON DUPLICATE KEY UPDATE wallpaper_preset=VALUES(wallpaper_preset), wallpaper_url=VALUES(wallpaper_url), wallpaper_dim=VALUES(wallpaper_dim),
				 wallpaper_blur=VALUES(wallpaper_blur), card_palette=VALUES(card_palette), columns=VALUES(columns), show_search=VALUES(show_search),
				 show_clock=VALUES(show_clock), card_density=VALUES(card_density), shortcuts_json=VALUES(shortcuts_json), updated_at=VALUES(updated_at)`,
				ctx.User.ID, cur.WallpaperPreset, cur.WallpaperURL, cur.WallpaperDim, cur.WallpaperBlur,
				cur.CardPalette, cur.Columns, ssInt, scInt, cur.CardDensity, cur.ShortcutsJSON, now,
			)
		} else {
			_, _ = s.store.SQL.Exec(
				`INSERT INTO dashboard_settings (user_id, wallpaper_preset, wallpaper_url, wallpaper_dim, wallpaper_blur, card_palette, columns, show_search, show_clock, card_density, shortcuts_json, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(user_id) DO UPDATE SET wallpaper_preset=excluded.wallpaper_preset, wallpaper_url=excluded.wallpaper_url, wallpaper_dim=excluded.wallpaper_dim,
				 wallpaper_blur=excluded.wallpaper_blur, card_palette=excluded.card_palette, columns=excluded.columns, show_search=excluded.show_search,
				 show_clock=excluded.show_clock, card_density=excluded.card_density, shortcuts_json=excluded.shortcuts_json, updated_at=excluded.updated_at`,
				ctx.User.ID, cur.WallpaperPreset, cur.WallpaperURL, cur.WallpaperDim, cur.WallpaperBlur,
				cur.CardPalette, cur.Columns, ssInt, scInt, cur.CardDensity, cur.ShortcutsJSON, now,
			)
		}
		if shouldResetTiles {
			_, _ = s.store.SQL.Exec(`UPDATE dashboard_items SET tile_style = 'auto', updated_at = ? WHERE user_id = ?`, now, ctx.User.ID)
		}
		if req.SetAsDefault != nil {
			if *req.SetAsDefault {
				_, _ = s.store.SQL.Exec(`UPDATE users SET homepage_template = 'desktop', default_focus_mode = 0, updated_at = ? WHERE id = ?`, now, ctx.User.ID)
			} else {
				_, _ = s.store.SQL.Exec(`UPDATE users SET homepage_template = 'command', updated_at = ? WHERE id = ?`, now, ctx.User.ID)
			}
		}
		return nil
	})
	updatedUser, err := s.getUserByID(ctx.User.ID)
	if err != nil || updatedUser == nil {
		updatedUser = ctx.User
	}
	resp := map[string]any{
		"settings":   cur,
		"is_default": updatedUser.HomepageTemplate == "desktop" && !updatedUser.DefaultFocusMode,
		"user":       s.toPublicUser(updatedUser),
	}
	if shouldResetTiles {
		resp["items"] = s.listDashboardItems(ctx.User.ID)
	}
	writeJSON(w, http.StatusOK, resp)
}
