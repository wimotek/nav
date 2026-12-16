package api

import (
	"crypto/tls"
	"database/sql"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wimotek/nav/internal/probe"
)

type BookmarkEndpoint struct {
	ID              int64   `json:"id"`
	BookmarkID      int64   `json:"bookmark_id"`
	URL             string  `json:"url"`
	CanonicalURL    string  `json:"canonical_url"`
	Label           string  `json:"label"`
	Note            string  `json:"note"`
	Icon            string  `json:"icon"`
	IsDefault       bool    `json:"is_default"`
	SortOrder       int     `json:"sort_order"`
	SkipHealthCheck bool    `json:"skip_health_check"`
	HealthStatus    string  `json:"health_status"`
	HealthCode      *int    `json:"health_code"`
	HealthError     *string `json:"health_error"`
	LatencyMS       *int    `json:"latency_ms"`
	LastCheckedAt   *string `json:"last_checked_at"`
	ClickCount      int     `json:"click_count"`
}

type BookmarkEndpointInput struct {
	ID              *int64 `json:"id,omitempty"`
	URL             string `json:"url"`
	Label           string `json:"label"`
	Note            string `json:"note"`
	Icon            string `json:"icon"`
	IsDefault       bool   `json:"is_default"`
	SkipHealthCheck bool   `json:"skip_health_check"`
}

type ResolvedGroup struct {
	ID            int64   `json:"id"`
	UserID        int64   `json:"user_id"`
	ParentID      *int64  `json:"parent_id"`
	Name          string  `json:"name"`
	Icon          string  `json:"icon"`
	Description   string  `json:"description"`
	SortOrder     int     `json:"sort_order"`
	SourceGroupID *int64  `json:"source_group_id"`
	AliasName     *string `json:"alias_name"`
	EffectiveName string  `json:"effective_name"`
	EffectiveIcon string  `json:"effective_icon"`
	IsMounted     bool    `json:"is_mounted"`
	IsLocked      bool    `json:"is_locked"`
}

type ResolvedBookmark struct {
	ID                   int64              `json:"id"`
	UserID               int64              `json:"user_id"`
	SourceID             *int64             `json:"source_id"`
	IsSoftLink           bool               `json:"is_soft_link"`
	IsProjected          bool               `json:"is_projected,omitempty"`
	ProjectedFromGroupID *int64             `json:"projected_from_group_id,omitempty"`
	Title                string             `json:"title"`
	URL                  string             `json:"url"`
	CanonicalURL         string             `json:"canonical_url"`
	Description          string             `json:"description"`
	IconURL              string             `json:"icon_url"`
	IsPublic             bool               `json:"is_public"`
	IsPinned             bool               `json:"is_pinned"`
	IsLocked             bool               `json:"is_locked"`
	PinSource            string             `json:"pin_source"`
	Rating               int                `json:"rating"`
	RatingSource         string             `json:"rating_source"`
	RatingNote           string             `json:"rating_note"`
	RatedAt              *string            `json:"rated_at"`
	RatedBy              *string            `json:"rated_by"`
	SortOrder            int                `json:"sort_order"`
	HealthStatus         string             `json:"health_status"`
	HealthCode           *int               `json:"health_code"`
	HealthError          *string            `json:"health_error"`
	LastCheckedAt        *string            `json:"last_checked_at"`
	ClickCount           int                `json:"click_count"`
	GroupIDs             []int64            `json:"group_ids"`
	Links                []BookmarkEndpoint `json:"links"`
	CreatedAt            string             `json:"created_at"`
	UpdatedAt            string             `json:"updated_at"`
}

func (s *Server) listGroups(userID int64) []ResolvedGroup {
	rows, err := s.store.SQL.Query(
		`SELECT id, user_id, parent_id, name, icon, description, sort_order, source_group_id, alias_name, is_locked
		 FROM groups WHERE user_id = ? ORDER BY sort_order ASC, id ASC`, userID,
	)
	if err != nil {
		return []ResolvedGroup{}
	}
	defer rows.Close()

	out := make([]ResolvedGroup, 0)
	for rows.Next() {
		var g ResolvedGroup
		var parentID, srcID sql.NullInt64
		var alias sql.NullString
		var isLock int
		if rows.Scan(&g.ID, &g.UserID, &parentID, &g.Name, &g.Icon, &g.Description, &g.SortOrder, &srcID, &alias, &isLock) == nil {
			if parentID.Valid {
				v := parentID.Int64
				g.ParentID = &v
			}
			if srcID.Valid {
				v := srcID.Int64
				g.SourceGroupID = &v
				g.IsMounted = true
			}
			if alias.Valid && alias.String != "" {
				v := alias.String
				g.AliasName = &v
			}
			g.IsLocked = isLock != 0
			g.EffectiveName = g.Name
			if g.AliasName != nil && *g.AliasName != "" {
				g.EffectiveName = *g.AliasName
			}
			g.EffectiveIcon = g.Icon
			if g.EffectiveIcon == "" {
				g.EffectiveIcon = "folder"
			}
			out = append(out, g)
		}
	}
	return out
}

func (s *Server) listBookmarkLinks(bookmarkID int64, fallbackURL string) []BookmarkEndpoint {
	rows, err := s.store.SQL.Query(
		`SELECT id, bookmark_id, url, canonical_url, label, note, icon, is_default, sort_order,
		        skip_health_check, health_status, health_code, health_error, latency_ms, last_checked_at, click_count
		 FROM bookmark_links WHERE bookmark_id = ? ORDER BY is_default DESC, sort_order ASC, id ASC`,
		bookmarkID,
	)
	if err != nil {
		return []BookmarkEndpoint{}
	}
	defer rows.Close()

	links := make([]BookmarkEndpoint, 0)
	for rows.Next() {
		var ep BookmarkEndpoint
		var isDef, skipHC int
		var hCode, latMs sql.NullInt64
		var hErr, lastChk sql.NullString
		if rows.Scan(
			&ep.ID, &ep.BookmarkID, &ep.URL, &ep.CanonicalURL, &ep.Label, &ep.Note, &ep.Icon,
			&isDef, &ep.SortOrder, &skipHC, &ep.HealthStatus, &hCode, &hErr, &latMs, &lastChk, &ep.ClickCount,
		) == nil {
			ep.IsDefault = isDef != 0
			ep.SkipHealthCheck = skipHC != 0
			if hCode.Valid {
				v := int(hCode.Int64)
				ep.HealthCode = &v
			}
			if hErr.Valid && hErr.String != "" {
				v := hErr.String
				ep.HealthError = &v
			}
			if latMs.Valid {
				v := int(latMs.Int64)
				ep.LatencyMS = &v
			}
			if lastChk.Valid && lastChk.String != "" {
				v := lastChk.String
				ep.LastCheckedAt = &v
			}
			links = append(links, ep)
		}
	}
	if len(links) == 0 && fallbackURL != "" {
		links = append(links, BookmarkEndpoint{
			ID:           bookmarkID * -1,
			BookmarkID:   bookmarkID,
			URL:          fallbackURL,
			CanonicalURL: canonicalizeURL(fallbackURL),
			Icon:         "number",
			IsDefault:    true,
			SortOrder:    1,
			HealthStatus: "unknown",
		})
	}
	return links
}

func (s *Server) getBookmarkGroupIDs(bookmarkID int64) []int64 {
	rows, err := s.store.SQL.Query(`SELECT group_id FROM bookmark_groups WHERE bookmark_id = ?`, bookmarkID)
	if err != nil {
		return []int64{}
	}
	defer rows.Close()
	ids := make([]int64, 0)
	for rows.Next() {
		var gid int64
		if rows.Scan(&gid) == nil {
			ids = append(ids, gid)
		}
	}
	return ids
}

func buildInPlaceholders(ids []int64) (string, []any) {
	if len(ids) == 0 {
		return "", nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args[i] = id
	}
	return strings.Join(placeholders, ","), args
}

func (s *Server) batchBookmarkGroupIDs(bookmarkIDs []int64) map[int64][]int64 {
	res := make(map[int64][]int64, len(bookmarkIDs))
	if len(bookmarkIDs) == 0 {
		return res
	}
	ph, args := buildInPlaceholders(bookmarkIDs)
	rows, err := s.store.SQL.Query(`SELECT bookmark_id, group_id FROM bookmark_groups WHERE bookmark_id IN (`+ph+`)`, args...)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var bid, gid int64
		if rows.Scan(&bid, &gid) == nil {
			res[bid] = append(res[bid], gid)
		}
	}
	return res
}

func (s *Server) batchBookmarkLinks(bookmarkIDs []int64) map[int64][]BookmarkEndpoint {
	res := make(map[int64][]BookmarkEndpoint, len(bookmarkIDs))
	if len(bookmarkIDs) == 0 {
		return res
	}
	ph, args := buildInPlaceholders(bookmarkIDs)
	rows, err := s.store.SQL.Query(
		`SELECT id, bookmark_id, url, canonical_url, label, note, icon, is_default, sort_order,
		        skip_health_check, health_status, health_code, health_error, latency_ms, last_checked_at, click_count
		 FROM bookmark_links WHERE bookmark_id IN (`+ph+`) ORDER BY is_default DESC, sort_order ASC, id ASC`,
		args...,
	)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var ep BookmarkEndpoint
		var isDef, skipHC int
		var hCode, latMs sql.NullInt64
		var hErr, lastChk sql.NullString
		if rows.Scan(
			&ep.ID, &ep.BookmarkID, &ep.URL, &ep.CanonicalURL, &ep.Label, &ep.Note, &ep.Icon,
			&isDef, &ep.SortOrder, &skipHC, &ep.HealthStatus, &hCode, &hErr, &latMs, &lastChk, &ep.ClickCount,
		) == nil {
			ep.IsDefault = isDef != 0
			ep.SkipHealthCheck = skipHC != 0
			if hCode.Valid {
				v := int(hCode.Int64)
				ep.HealthCode = &v
			}
			if hErr.Valid && hErr.String != "" {
				v := hErr.String
				ep.HealthError = &v
			}
			if latMs.Valid {
				v := int(latMs.Int64)
				ep.LatencyMS = &v
			}
			if lastChk.Valid && lastChk.String != "" {
				v := lastChk.String
				ep.LastCheckedAt = &v
			}
			res[ep.BookmarkID] = append(res[ep.BookmarkID], ep)
		}
	}
	return res
}

func (s *Server) batchRawBookmarks(ids []int64) map[int64]ResolvedBookmark {
	res := make(map[int64]ResolvedBookmark, len(ids))
	if len(ids) == 0 {
		return res
	}
	ph, args := buildInPlaceholders(ids)
	rows, err := s.store.SQL.Query(
		`SELECT id, user_id, source_id, title, url, canonical_url, description, icon_url,
		        is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note,
		        rated_at, rated_by, sort_order, health_status, health_code, health_error,
		        last_checked_at, click_count, created_at, updated_at
		 FROM bookmarks WHERE id IN (`+ph+`)`,
		args...,
	)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		if bm, scanErr := s.scanBookmarkRow(rows); scanErr == nil {
			res[bm.ID] = bm
		}
	}
	return res
}

func (s *Server) listBookmarks(userID int64, publicOnly bool) []ResolvedBookmark {
	q := `SELECT id, user_id, source_id, title, url, canonical_url, description, icon_url,
	             is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note,
	             rated_at, rated_by, sort_order, health_status, health_code, health_error,
	             last_checked_at, click_count, created_at, updated_at
	      FROM bookmarks WHERE user_id = ?`
	if publicOnly {
		q += ` AND is_public = 1`
	}
	q += ` ORDER BY is_pinned DESC, rating DESC, sort_order ASC, click_count DESC, id ASC`

	rows, err := s.store.SQL.Query(q, userID)
	if err != nil {
		return []ResolvedBookmark{}
	}
	defer rows.Close()

	out := make([]ResolvedBookmark, 0)
	for rows.Next() {
		bm, scanErr := s.scanBookmarkRow(rows)
		if scanErr == nil {
			out = append(out, bm)
		}
	}
	_ = rows.Close()

	if len(out) == 0 {
		return out
	}

	// Batch load group memberships, soft-link sources, and endpoints in O(1) queries (no N+1).
	ownIDs := make([]int64, 0, len(out))
	srcIDSet := make(map[int64]struct{})
	linkTargetSet := make(map[int64]struct{}, len(out))
	for i := range out {
		ownIDs = append(ownIDs, out[i].ID)
		if out[i].SourceID != nil {
			srcIDSet[*out[i].SourceID] = struct{}{}
			linkTargetSet[*out[i].SourceID] = struct{}{}
		} else {
			linkTargetSet[out[i].ID] = struct{}{}
		}
	}
	srcIDs := make([]int64, 0, len(srcIDSet))
	for id := range srcIDSet {
		srcIDs = append(srcIDs, id)
	}
	linkTargetIDs := make([]int64, 0, len(linkTargetSet))
	for id := range linkTargetSet {
		linkTargetIDs = append(linkTargetIDs, id)
	}

	groupMap := s.batchBookmarkGroupIDs(ownIDs)
	srcMap := s.batchRawBookmarks(srcIDs)
	linksMap := s.batchBookmarkLinks(linkTargetIDs)

	for i := range out {
		b := &out[i]
		if gids, ok := groupMap[b.ID]; ok {
			b.GroupIDs = gids
		} else {
			b.GroupIDs = []int64{}
		}
		targetID := b.ID
		if b.SourceID != nil {
			targetID = *b.SourceID
			if src, ok := srcMap[targetID]; ok {
				b.Title = src.Title
				b.URL = src.URL
				b.CanonicalURL = src.CanonicalURL
				b.Description = src.Description
				b.IconURL = src.IconURL
				b.HealthStatus = src.HealthStatus
				b.HealthCode = src.HealthCode
				b.HealthError = src.HealthError
				b.LastCheckedAt = src.LastCheckedAt
				if b.Rating == 0 && src.Rating > 0 {
					b.Rating = src.Rating
					b.RatingSource = src.RatingSource
					b.RatingNote = src.RatingNote
				}
			}
		}
		if eps, ok := linksMap[targetID]; ok && len(eps) > 0 {
			b.Links = eps
		} else if b.URL != "" {
			b.Links = []BookmarkEndpoint{{
				ID:           targetID * -1,
				BookmarkID:   targetID,
				URL:          b.URL,
				CanonicalURL: canonicalizeURL(b.URL),
				Icon:         "number",
				IsDefault:    true,
				SortOrder:    1,
				HealthStatus: "unknown",
			}}
		} else {
			b.Links = []BookmarkEndpoint{}
		}
		if b.IconURL == "" {
			b.IconURL = generateInitialIconURI(b.Title)
		}
	}
	return out
}

func (s *Server) scanBookmarkRow(row interface {
	Scan(dest ...any) error
}) (ResolvedBookmark, error) {
	var b ResolvedBookmark
	var srcID, hCode sql.NullInt64
	var isPub, isPin, isLock int
	var ratedAt, ratedBy, hErr, lastChk sql.NullString
	err := row.Scan(
		&b.ID, &b.UserID, &srcID, &b.Title, &b.URL, &b.CanonicalURL, &b.Description, &b.IconURL,
		&isPub, &isPin, &isLock, &b.PinSource, &b.Rating, &b.RatingSource, &b.RatingNote,
		&ratedAt, &ratedBy, &b.SortOrder, &b.HealthStatus, &hCode, &hErr,
		&lastChk, &b.ClickCount, &b.CreatedAt, &b.UpdatedAt,
	)
	if err != nil {
		return b, err
	}
	if srcID.Valid {
		v := srcID.Int64
		b.SourceID = &v
		b.IsSoftLink = true
	}
	b.IsPublic = isPub != 0
	b.IsPinned = isPin != 0
	b.IsLocked = isLock != 0
	if ratedAt.Valid && ratedAt.String != "" {
		v := ratedAt.String
		b.RatedAt = &v
	}
	if ratedBy.Valid && ratedBy.String != "" {
		v := ratedBy.String
		b.RatedBy = &v
	}
	if hCode.Valid {
		v := int(hCode.Int64)
		b.HealthCode = &v
	}
	if hErr.Valid && hErr.String != "" {
		v := hErr.String
		b.HealthError = &v
	}
	if lastChk.Valid && lastChk.String != "" {
		v := lastChk.String
		b.LastCheckedAt = &v
	}
	if b.GroupIDs == nil {
		b.GroupIDs = []int64{}
	}
	if b.Links == nil {
		b.Links = []BookmarkEndpoint{}
	}
	return b, nil
}

func (s *Server) getRawBookmark(id int64) (*ResolvedBookmark, error) {
	row := s.store.SQL.QueryRow(
		`SELECT id, user_id, source_id, title, url, canonical_url, description, icon_url,
		        is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note,
		        rated_at, rated_by, sort_order, health_status, health_code, health_error,
		        last_checked_at, click_count, created_at, updated_at
		 FROM bookmarks WHERE id = ?`, id,
	)
	bm, err := s.scanBookmarkRow(row)
	if err != nil {
		return nil, err
	}
	bm.GroupIDs = s.getBookmarkGroupIDs(bm.ID)
	targetID := bm.ID
	if bm.SourceID != nil {
		targetID = *bm.SourceID
	}
	bm.Links = s.listBookmarkLinks(targetID, bm.URL)
	if bm.IconURL == "" {
		bm.IconURL = generateInitialIconURI(bm.Title)
	}
	return &bm, nil
}

func (s *Server) canEditBookmark(u *UserRecord, ownerUserID int64) bool {
	if ownerUserID == 0 {
		return u.Role == "owner" || u.Role == "admin"
	}
	return ownerUserID == u.ID
}

// ============================================================
// GET /api/nav, /api/search, /api/profiles/{username}, /go/{id}
// ============================================================

func (s *Server) handleGetNav(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	siteGroups := s.listGroups(0)
	siteBookmarks := s.listBookmarks(0, false)
	mineGroups := []ResolvedGroup{}
	mineBookmarks := []ResolvedBookmark{}
	if ctx.User != nil {
		mineGroups = s.listGroups(ctx.User.ID)
		mineBookmarks = s.listBookmarks(ctx.User.ID, false)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"site": map[string]any{"groups": siteGroups, "bookmarks": siteBookmarks},
		"mine": map[string]any{"groups": mineGroups, "bookmarks": mineBookmarks},
	})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	scope := r.URL.Query().Get("scope")
	if scope != "site" {
		scope = "mine"
	}
	includeSite := true
	if raw := r.URL.Query().Get("include_site"); raw != "" {
		includeSite = raw == "true"
	} else if ctx.User != nil {
		includeSite = ctx.User.SearchIncludeSite
	}

	matches := func(b ResolvedBookmark) bool {
		if q == "" {
			return true
		}
		if strings.Contains(strings.ToLower(b.Title), q) ||
			strings.Contains(strings.ToLower(b.URL), q) ||
			strings.Contains(strings.ToLower(b.Description), q) {
			return true
		}
		for _, l := range b.Links {
			if strings.Contains(strings.ToLower(l.URL), q) ||
				strings.Contains(strings.ToLower(l.Label), q) ||
				strings.Contains(strings.ToLower(l.Note), q) {
				return true
			}
		}
		return false
	}

	type searchItem struct {
		Scope    string           `json:"scope"`
		Bookmark ResolvedBookmark `json:"bookmark"`
	}
	results := make([]searchItem, 0)
	if scope == "mine" && ctx.User != nil {
		for _, b := range s.listBookmarks(ctx.User.ID, false) {
			if matches(b) {
				results = append(results, searchItem{Scope: "mine", Bookmark: b})
			}
		}
		if includeSite {
			for _, b := range s.listBookmarks(0, false) {
				if matches(b) {
					results = append(results, searchItem{Scope: "site", Bookmark: b})
				}
			}
		}
	} else {
		for _, b := range s.listBookmarks(0, false) {
			if matches(b) {
				results = append(results, searchItem{Scope: "site", Bookmark: b})
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"query": q, "results": results})
}

func (s *Server) handleGetProfile(w http.ResponseWriter, r *http.Request) {
	ctx := s.authenticate(r)
	uname := strings.TrimSpace(r.PathValue("username"))
	row := s.store.SQL.QueryRow(`SELECT `+userSelectCols+` FROM users WHERE username = ? LIMIT 1`, uname)
	u, err := s.scanUser(row)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Profile not found")
		return
	}
	isOwnerViewer := ctx.User != nil && ctx.User.ID == u.ID
	groups := s.listGroups(u.ID)
	bookmarks := s.listBookmarks(u.ID, !isOwnerViewer)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":            s.toPublicUser(u),
		"groups":          groups,
		"bookmarks":       bookmarks,
		"is_owner_viewer": isOwnerViewer,
	})
}

func (s *Server) handleGoRedirect(w http.ResponseWriter, r *http.Request) {
	id, ok := parsePathID(r, "id")
	if !ok {
		http.Error(w, "Invalid bookmark ID", http.StatusBadRequest)
		return
	}
	raw, err := s.getRawBookmark(id)
	if err != nil {
		http.Error(w, "Bookmark not found", http.StatusNotFound)
		return
	}
	target := raw
	if raw.SourceID != nil {
		if src, err2 := s.getRawBookmark(*raw.SourceID); err2 == nil {
			target = src
		}
	}

	redirectURL := target.URL
	var chosenLinkID int64
	chosenLabel := ""
	if rawLink := strings.TrimSpace(r.URL.Query().Get("link")); rawLink != "" {
		linkID, err2 := strconv.ParseInt(rawLink, 10, 64)
		if err2 != nil || linkID <= 0 {
			http.Error(w, "Invalid link ID", http.StatusBadRequest)
			return
		}
		var epURL, epLabel string
		if qErr := s.store.SQL.QueryRow(`SELECT url, label FROM bookmark_links WHERE id = ? AND bookmark_id = ?`, linkID, target.ID).Scan(&epURL, &epLabel); qErr != nil {
			http.Error(w, "Bookmark link not found", http.StatusNotFound)
			return
		}
		redirectURL = epURL
		chosenLinkID = linkID
		chosenLabel = epLabel
	} else if len(target.Links) > 0 {
		redirectURL = target.Links[0].URL
		if target.Links[0].ID > 0 {
			chosenLinkID = target.Links[0].ID
		}
		chosenLabel = target.Links[0].Label
	}

	if !isValidHTTPURL(redirectURL) {
		http.Error(w, "Unsafe URL", http.StatusBadRequest)
		return
	}

	ctx := s.authenticate(r)
	var actorID *int64
	if ctx.User != nil {
		actorID = &ctx.User.ID
	}
	title := target.Title
	if chosenLabel != "" {
		title = title + " · " + chosenLabel
	}
	ref := r.Referer()
	if ref == "" {
		ref = "Direct / New Tab"
	}
	if len(ref) > 200 {
		ref = ref[:200]
	}
	ua := r.UserAgent()
	if len(ua) > 200 {
		ua = ua[:200]
	}

	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET click_count = click_count + 1 WHERE id = ?`, raw.ID)
		if raw.SourceID != nil && target.ID != raw.ID {
			_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET click_count = click_count + 1 WHERE id = ?`, target.ID)
		}
		if chosenLinkID > 0 {
			_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET click_count = click_count + 1 WHERE id = ?`, chosenLinkID)
		}
		_, _ = s.store.SQL.Exec(
			`INSERT INTO click_logs (bookmark_id, bookmark_title, user_id, ip, country, region, referrer, user_agent, created_at)
			 VALUES (?, ?, ?, ?, 'Direct', 'Web', ?, ?, ?)`,
			target.ID, title, actorID, clientIP(r), ref, ua, nowISO(),
		)
		return nil
	})
	http.Redirect(w, r, redirectURL, http.StatusFound)
}

// ============================================================
// BOOKMARKS CRUD, META FETCH, SOFT-LINKS, RATING, PIN, PROBE
// ============================================================

var titleTagRe = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)

func (s *Server) handleFetchMeta(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAuth(w, r); !ok {
		return
	}
	var req struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}
	rawURL := strings.TrimSpace(req.URL)
	if !isValidHTTPURL(rawURL) {
		writeErr(w, http.StatusBadRequest, "Only http:// and https:// URLs are allowed")
		return
	}

	// Verify target via SSRF-safe probe first
	allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
	checkRes := probe.Check(r.Context(), rawURL, allowLan)
	if checkRes.Error == "cloud_metadata_blocked" || checkRes.Error == "lan_probe_disabled" {
		writeErr(w, http.StatusBadRequest, "Metadata fetch blocked: "+checkRes.Error)
		return
	}

	u, _ := url.Parse(rawURL)
	title := u.Hostname()
	desc := ""
	iconURL := ""

	client := &http.Client{
		Timeout: 6 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, //nolint:gosec
		},
	}
	httpReq, err := http.NewRequestWithContext(r.Context(), http.MethodGet, rawURL, nil)
	if err == nil {
		httpReq.Header.Set("User-Agent", "Mozilla/5.0 (compatible; nav-bot/1.0)")
		if resp, doErr := client.Do(httpReq); doErr == nil {
			defer resp.Body.Close()
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
			if m := titleTagRe.FindSubmatch(body); len(m) >= 2 {
				t := strings.TrimSpace(string(m[1]))
				if t != "" {
					title = t
				}
			}
		}
	}
	if iconURL == "" {
		iconURL = generateInitialIconURI(title)
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"title":       title,
		"description": desc,
		"iconUrl":     iconURL,
	})
}

func (s *Server) syncBookmarkLinks(bookmarkID int64, primaryURL string, inputs []BookmarkEndpointInput) error {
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
		clean = append(clean, BookmarkEndpointInput{
			URL:       primaryURL,
			Label:     "",
			Icon:      "number",
			IsDefault: true,
		})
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

	_, err := s.store.SQL.Exec(`DELETE FROM bookmark_links WHERE bookmark_id = ?`, bookmarkID)
	if err != nil {
		return err
	}
	for i, ep := range clean {
		defInt := 0
		if ep.IsDefault {
			defInt = 1
		}
		skipInt := 0
		if ep.SkipHealthCheck {
			skipInt = 1
		}
		_, err = s.store.SQL.Exec(
			`INSERT INTO bookmark_links (bookmark_id, url, canonical_url, label, note, icon, is_default, sort_order, skip_health_check, health_status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`,
			bookmarkID, ep.URL, canonicalizeURL(ep.URL), strings.TrimSpace(ep.Label), strings.TrimSpace(ep.Note),
			normalizeEndpointIcon(ep.Icon), defInt, i+1, skipInt, now, now,
		)
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) handleCreateBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Scope       string                  `json:"scope"`
		Title       string                  `json:"title"`
		URL         string                  `json:"url"`
		Links       []BookmarkEndpointInput `json:"links"`
		Description string                  `json:"description"`
		IconURL     string                  `json:"icon_url"`
		IconSVG     string                  `json:"icon_svg"`
		IsPublic    *bool                   `json:"is_public"`
		IsPinned    bool                    `json:"is_pinned"`
		IsLocked    bool                    `json:"is_locked"`
		Rating      *int                    `json:"rating"`
		RatingNote  string                  `json:"rating_note"`
		GroupIDs    []int64                 `json:"group_ids"`
	}
	if err := decodeJSON(r, &req, 512*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}

	targetUserID := ctx.User.ID
	if req.Scope == "site" {
		if ctx.User.Role != "owner" && ctx.User.Role != "admin" {
			writeErr(w, http.StatusForbidden, "Admin privileges required for site bookmarks")
			return
		}
		targetUserID = 0
	} else {
		if allowed, used, limit := s.checkPersonalQuota(ctx.User, "bookmarks"); !allowed {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code":  "quota_exceeded",
				"field": "bookmarks",
				"used":  used,
				"limit": limit,
				"error": "Personal bookmark quota exceeded",
			})
			return
		}
	}

	rawURL := strings.TrimSpace(req.URL)
	if rawURL == "" && len(req.Links) > 0 {
		for _, l := range req.Links {
			if l.IsDefault && isValidHTTPURL(l.URL) {
				rawURL = strings.TrimSpace(l.URL)
				break
			}
		}
		if rawURL == "" {
			rawURL = strings.TrimSpace(req.Links[0].URL)
		}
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
	iconURL, iconErr := resolveIconInput(req.IconURL, req.IconSVG, title)
	if iconErr != nil {
		writeErr(w, http.StatusBadRequest, iconErr.Error())
		return
	}
	isPub := 1
	if req.IsPublic != nil && !*req.IsPublic {
		isPub = 0
	}
	isPin := 0
	pinSrc := "none"
	if req.IsPinned {
		isPin = 1
		pinSrc = "manual"
	}
	isLock := 0
	if req.IsLocked {
		isLock = 1
	}
	rating := 0
	ratingSrc := "none"
	var ratedAt, ratedBy *string
	now := nowISO()
	if req.Rating != nil && *req.Rating >= 1 && *req.Rating <= 5 {
		rating = *req.Rating
		ratingSrc = "manual"
		ratedAt = &now
		un := ctx.User.Username
		ratedBy = &un
	}

	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO bookmarks (user_id, title, url, canonical_url, description, icon_url, is_public, is_pinned, is_locked, pin_source, rating, rating_source, rating_note, rated_at, rated_by, sort_order, health_status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'unknown', ?, ?)`,
			targetUserID, title, rawURL, canonicalizeURL(rawURL), strings.TrimSpace(req.Description), iconURL,
			isPub, isPin, isLock, pinSrc, rating, ratingSrc, strings.TrimSpace(req.RatingNote), ratedAt, ratedBy, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		if e := s.syncBookmarkLinks(newID, rawURL, req.Links); e != nil {
			return e
		}
		for _, gid := range req.GroupIDs {
			if gid > 0 {
				_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, newID, gid)
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create bookmark: "+err.Error())
		return
	}

	created, _ := s.getRawBookmark(newID)
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "bookmark.created", "bookmark", fmt.Sprintf("%d", newID), "新增书签「"+title+"」", clientIP(r))
	writeJSON(w, http.StatusCreated, map[string]any{"bookmark": created})
}

func (s *Server) handleSaveSoftLink(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	srcID, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	src, err := s.getRawBookmark(srcID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Source bookmark not found")
		return
	}
	var req struct {
		GroupIDs []int64 `json:"group_ids"`
	}
	_ = decodeJSON(r, &req, 8192)

	// Deduplicate by canonical_url for the user
	var existingID int64
	if err := s.store.SQL.QueryRow(`SELECT id FROM bookmarks WHERE user_id = ? AND canonical_url = ? LIMIT 1`, ctx.User.ID, src.CanonicalURL).Scan(&existingID); err == nil {
		bm, _ := s.getRawBookmark(existingID)
		writeJSON(w, http.StatusOK, map[string]any{"deduplicated": true, "bookmark": bm})
		return
	}

	now := nowISO()
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO bookmarks (user_id, source_id, title, url, canonical_url, description, icon_url, is_public, sort_order, health_status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
			ctx.User.ID, src.ID, src.Title, src.URL, src.CanonicalURL, src.Description, src.IconURL, src.HealthStatus, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		for _, gid := range req.GroupIDs {
			if gid > 0 {
				_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, newID, gid)
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to save soft link")
		return
	}
	bm, _ := s.getRawBookmark(newID)
	writeJSON(w, http.StatusCreated, map[string]any{"deduplicated": false, "bookmark": bm})
}

func (s *Server) handleUpdateBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}

	var req struct {
		Title              *string                 `json:"title"`
		URL                *string                 `json:"url"`
		Links              []BookmarkEndpointInput `json:"links"`
		Description        *string                 `json:"description"`
		IconURL            *string                 `json:"icon_url"`
		IconSVG            *string                 `json:"icon_svg"`
		IsPublic           *bool                   `json:"is_public"`
		IsPinned           *bool                   `json:"is_pinned"`
		IsLocked           *bool                   `json:"is_locked"`
		Rating             *int                    `json:"rating"`
		RatingNote         *string                 `json:"rating_note"`
		UnlockManualRating bool                    `json:"unlock_manual_rating"`
		SortOrder          *int                    `json:"sort_order"`
		GroupIDs           []int64                 `json:"group_ids"`
	}
	if err := decodeJSON(r, &req, 512*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid JSON payload")
		return
	}

	title := cur.Title
	if req.Title != nil && strings.TrimSpace(*req.Title) != "" {
		title = strings.TrimSpace(*req.Title)
	}
	rawURL := cur.URL
	if req.URL != nil && isValidHTTPURL(*req.URL) {
		rawURL = strings.TrimSpace(*req.URL)
	}
	if len(req.Links) > 0 {
		for _, l := range req.Links {
			if l.IsDefault && isValidHTTPURL(l.URL) {
				rawURL = strings.TrimSpace(l.URL)
				break
			}
		}
	}
	desc := cur.Description
	if req.Description != nil {
		desc = strings.TrimSpace(*req.Description)
	}
	iconURL := cur.IconURL
	if req.IconSVG != nil && strings.TrimSpace(*req.IconSVG) != "" {
		safeURI, svgErr := sanitizeSVGIcon(*req.IconSVG)
		if svgErr != nil {
			writeErr(w, http.StatusBadRequest, svgErr.Error())
			return
		}
		iconURL = safeURI
	} else if req.IconURL != nil {
		safeURI, iconErr := resolveIconInput(*req.IconURL, "", title)
		if iconErr != nil {
			writeErr(w, http.StatusBadRequest, iconErr.Error())
			return
		}
		iconURL = safeURI
	}
	isPub := 0
	if cur.IsPublic {
		isPub = 1
	}
	if req.IsPublic != nil {
		if *req.IsPublic {
			isPub = 1
		} else {
			isPub = 0
		}
	}
	isPin := 0
	pinSrc := cur.PinSource
	if cur.IsPinned {
		isPin = 1
	}
	if req.IsPinned != nil {
		if *req.IsPinned {
			isPin = 1
		} else {
			isPin = 0
		}
		pinSrc = "manual"
	}
	isLock := 0
	if cur.IsLocked {
		isLock = 1
	}
	if req.IsLocked != nil {
		if *req.IsLocked {
			isLock = 1
		} else {
			isLock = 0
		}
	}
	rating := cur.Rating
	ratingSrc := cur.RatingSource
	ratingNote := cur.RatingNote
	if req.RatingNote != nil {
		ratingNote = strings.TrimSpace(*req.RatingNote)
	}
	if req.UnlockManualRating && ratingSrc == "manual" {
		ratingSrc = "auto"
	}
	if req.Rating != nil && *req.Rating >= 0 && *req.Rating <= 5 {
		rating = *req.Rating
		if rating == 0 {
			ratingSrc = "none"
		} else {
			ratingSrc = "manual"
		}
	}
	sortOrder := cur.SortOrder
	if req.SortOrder != nil {
		sortOrder = *req.SortOrder
	}

	detached := cur.SourceID != nil
	now := nowISO()
	err = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE bookmarks SET source_id = NULL, title = ?, url = ?, canonical_url = ?, description = ?, icon_url = ?,
			 is_public = ?, is_pinned = ?, is_locked = ?, pin_source = ?, rating = ?, rating_source = ?, rating_note = ?, sort_order = ?, updated_at = ?
			 WHERE id = ?`,
			title, rawURL, canonicalizeURL(rawURL), desc, iconURL,
			isPub, isPin, isLock, pinSrc, rating, ratingSrc, ratingNote, sortOrder, now, id,
		)
		if e != nil {
			return e
		}
		if len(req.Links) > 0 {
			if e := s.syncBookmarkLinks(id, rawURL, req.Links); e != nil {
				return e
			}
		} else if detached {
			if e := s.syncBookmarkLinks(id, rawURL, nil); e != nil {
				return e
			}
		}
		if req.GroupIDs != nil {
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE bookmark_id = ?`, id)
			for _, gid := range req.GroupIDs {
				if gid > 0 {
					_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, id, gid)
				}
			}
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to update bookmark")
		return
	}
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{
		"bookmark":             updated,
		"detachedFromSoftLink": detached,
	})
}

func (s *Server) handleSetDefaultLink(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	var req struct {
		LinkID int64 `json:"link_id"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil || req.LinkID <= 0 {
		writeErr(w, http.StatusBadRequest, "Invalid link_id")
		return
	}

	var chosenURL string
	if err := s.store.SQL.QueryRow(`SELECT url FROM bookmark_links WHERE id = ? AND bookmark_id = ?`, req.LinkID, id).Scan(&chosenURL); err != nil {
		writeErr(w, http.StatusNotFound, "Link not found")
		return
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 0 WHERE bookmark_id = ?`, id)
		_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 1, updated_at = ? WHERE id = ?`, now, req.LinkID)
		_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET url = ?, canonical_url = ?, updated_at = ? WHERE id = ?`, chosenURL, canonicalizeURL(chosenURL), now, id)
		return nil
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"bookmark": updated, "detachedFromSoftLink": false})
}

func (s *Server) handleRateBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	var req struct {
		Rating  int    `json:"rating"`
		Channel string `json:"channel"`
		Note    string `json:"note"`
	}
	if err := decodeJSON(r, &req, 8192); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	ch := req.Channel
	if ch != "auto" && ch != "ai" && ch != "manual" {
		ch = "manual"
	}
	if cur.RatingSource == "manual" && ch != "manual" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "manual_rating_protected",
			"error":    "该条目的评分已由人工精修锁定，机器/AI 评分不得覆盖人工值",
			"skipped":  true,
			"reason":   "manual_protected",
			"bookmark": cur,
		})
		return
	}
	if req.Rating < 0 || req.Rating > 5 {
		writeErr(w, http.StatusBadRequest, "Rating must be between 0 and 5")
		return
	}
	nextSrc := ch
	if req.Rating == 0 {
		nextSrc = "none"
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE bookmarks SET rating = ?, rating_source = ?, rating_note = ?, rated_at = ?, rated_by = ?, updated_at = ? WHERE id = ?`,
			req.Rating, nextSrc, strings.TrimSpace(req.Note), now, ctx.User.Username, now, id,
		)
		return e
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"skipped": false, "bookmark": updated})
}

func (s *Server) handleUnlockRating(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE bookmarks SET rating_source = 'auto', updated_at = ? WHERE id = ?`, nowISO(), id)
		return e
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "bookmark": updated})
}

func (s *Server) handlePinBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	var req struct {
		IsPinned bool   `json:"is_pinned"`
		Channel  string `json:"channel"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	ch := req.Channel
	if ch != "auto" && ch != "ai" && ch != "manual" {
		ch = "manual"
	}
	if cur.PinSource == "manual" && ch != "manual" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"code":     "manual_pin_protected",
			"error":    "该条目的置顶状态已由人工决定，机器不得覆盖",
			"skipped":  true,
			"bookmark": cur,
		})
		return
	}
	pinInt := 0
	if req.IsPinned {
		pinInt = 1
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE bookmarks SET is_pinned = ?, pin_source = ?, updated_at = ? WHERE id = ?`, pinInt, ch, nowISO(), id)
		return e
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"skipped": false, "bookmark": updated})
}

func (s *Server) handleSetBookmarkLock(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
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
		_, e := s.store.SQL.Exec(`UPDATE bookmarks SET is_locked = ?, updated_at = ? WHERE id = ?`, lockInt, nowISO(), id)
		return e
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"bookmark": updated})
}

func (s *Server) handleSetBookmarkIcon(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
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
		_, e := s.store.SQL.Exec(`UPDATE bookmarks SET icon_url = ?, updated_at = ? WHERE id = ?`, safeURI, nowISO(), id)
		return e
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{"bookmark": updated})
}

func (s *Server) handleDeleteBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	if cur.IsLocked {
		writeErr(w, http.StatusForbidden, "该书签已锁定禁止删除，请先解锁")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE bookmark_id = ?`, id)
		_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_links WHERE bookmark_id = ?`, id)
		_, e := s.store.SQL.Exec(`DELETE FROM bookmarks WHERE id = ?`, id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleReorderBookmarks(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Scope      string  `json:"scope"`
		OrderedIDs []int64 `json:"ordered_ids"`
		IDs        []int64 `json:"ids"`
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
	targetUID := ctx.User.ID
	if req.Scope == "site" {
		if ctx.User.Role != "owner" && ctx.User.Role != "admin" {
			writeErr(w, http.StatusForbidden, "Admin privileges required")
			return
		}
		targetUID = 0
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		for idx, id := range ids {
			_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET sort_order = ?, updated_at = ? WHERE id = ? AND user_id = ?`, idx+1, now, id, targetUID)
		}
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleProbeBookmark(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid bookmark ID")
		return
	}
	cur, err := s.getRawBookmark(id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "Bookmark not found")
		return
	}
	if !s.canEditBookmark(ctx.User, cur.UserID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	targetID := cur.ID
	if cur.SourceID != nil {
		targetID = *cur.SourceID
	}
	links := s.listBookmarkLinks(targetID, cur.URL)
	inputs := make([]probe.EndpointCheckInput, 0, len(links))
	for _, l := range links {
		inputs = append(inputs, probe.EndpointCheckInput{
			ID:              l.ID,
			URL:             l.URL,
			Label:           l.Label,
			IsDefault:       l.IsDefault,
			SkipHealthCheck: l.SkipHealthCheck,
		})
	}
	allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
	results, agg := probe.CheckEndpoints(r.Context(), inputs, allowLan)
	now := nowISO()

	_ = s.store.WithWriteLock(func() error {
		for _, res := range results {
			if res.ID > 0 {
				var codeArg any
				if res.StatusCode > 0 {
					codeArg = res.StatusCode
				}
				var errArg any
				if res.Error != "" {
					errArg = res.Error
				}
				_, _ = s.store.SQL.Exec(
					`UPDATE bookmark_links SET health_status = ?, health_code = ?, health_error = ?, latency_ms = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`,
					res.HealthStatus, codeArg, errArg, res.LatencyMS, now, now, res.ID,
				)
			}
		}
		var aggCode any
		if agg.Code != nil {
			aggCode = *agg.Code
		}
		var aggErr any
		if agg.Error != "" {
			aggErr = agg.Error
		}
		_, _ = s.store.SQL.Exec(
			`UPDATE bookmarks SET health_status = ?, health_code = ?, health_error = ?, last_checked_at = ?, updated_at = ? WHERE id = ?`,
			agg.Status, aggCode, aggErr, now, now, targetID,
		)
		return nil
	})
	updated, _ := s.getRawBookmark(id)
	writeJSON(w, http.StatusOK, map[string]any{
		"bookmark":  updated,
		"results":   results,
		"aggregate": agg,
	})
}

// ============================================================
// GROUPS CRUD & MOUNTING
// ============================================================

func (s *Server) handleCreateGroup(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var req struct {
		Scope         string `json:"scope"`
		Name          string `json:"name"`
		Icon          string `json:"icon"`
		Description   string `json:"description"`
		ParentID      *int64 `json:"parent_id"`
		SourceGroupID *int64 `json:"source_group_id"`
		AliasName     string `json:"alias_name"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	targetUID := ctx.User.ID
	if req.Scope == "site" {
		if ctx.User.Role != "owner" && ctx.User.Role != "admin" {
			writeErr(w, http.StatusForbidden, "Admin privileges required")
			return
		}
		targetUID = 0
	} else {
		if allowed, used, limit := s.checkPersonalQuota(ctx.User, "groups"); !allowed {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"code":  "quota_exceeded",
				"field": "groups",
				"used":  used,
				"limit": limit,
				"error": "Personal group quota exceeded",
			})
			return
		}
	}

	name := strings.TrimSpace(req.Name)
	if name == "" && req.SourceGroupID != nil {
		_ = s.store.SQL.QueryRow(`SELECT name FROM groups WHERE id = ?`, *req.SourceGroupID).Scan(&name)
	}
	if name == "" {
		writeErr(w, http.StatusBadRequest, "Group name is required")
		return
	}
	icon := strings.TrimSpace(req.Icon)
	if icon == "" {
		icon = "folder"
	}
	var aliasArg any
	if strings.TrimSpace(req.AliasName) != "" {
		aliasArg = strings.TrimSpace(req.AliasName)
	}
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO groups (user_id, parent_id, source_group_id, name, icon, description, alias_name, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
			targetUID, req.ParentID, req.SourceGroupID, name, icon, strings.TrimSpace(req.Description), aliasArg, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "Failed to create group")
		return
	}
	groups := s.listGroups(targetUID)
	for _, g := range groups {
		if g.ID == newID {
			writeJSON(w, http.StatusCreated, map[string]any{"group": g})
			return
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{"group": ResolvedGroup{ID: newID, UserID: targetUID, Name: name, EffectiveName: name, Icon: icon, EffectiveIcon: icon}})
}

func (s *Server) handleUpdateGroup(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid group ID")
		return
	}
	var ownerUID int64
	if err := s.store.SQL.QueryRow(`SELECT user_id FROM groups WHERE id = ?`, id).Scan(&ownerUID); err != nil {
		writeErr(w, http.StatusNotFound, "Group not found")
		return
	}
	if !s.canEditBookmark(ctx.User, ownerUID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	var req struct {
		Name        *string `json:"name"`
		Icon        *string `json:"icon"`
		Description *string `json:"description"`
		AliasName   *string `json:"alias_name"`
		SortOrder   *int    `json:"sort_order"`
		IsLocked    *bool   `json:"is_locked"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "Invalid payload")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET name = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*req.Name), nowISO(), id)
		}
		if req.Icon != nil {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET icon = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*req.Icon), nowISO(), id)
		}
		if req.Description != nil {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET description = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*req.Description), nowISO(), id)
		}
		if req.AliasName != nil {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET alias_name = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*req.AliasName), nowISO(), id)
		}
		if req.SortOrder != nil {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET sort_order = ?, updated_at = ? WHERE id = ?`, *req.SortOrder, nowISO(), id)
		}
		if req.IsLocked != nil {
			lockInt := 0
			if *req.IsLocked {
				lockInt = 1
			}
			_, _ = s.store.SQL.Exec(`UPDATE groups SET is_locked = ?, updated_at = ? WHERE id = ?`, lockInt, nowISO(), id)
		}
		return nil
	})
	for _, g := range s.listGroups(ownerUID) {
		if g.ID == id {
			writeJSON(w, http.StatusOK, map[string]any{"group": g})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSetGroupLock(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid group ID")
		return
	}
	var ownerUID int64
	if err := s.store.SQL.QueryRow(`SELECT user_id FROM groups WHERE id = ?`, id).Scan(&ownerUID); err != nil {
		writeErr(w, http.StatusNotFound, "Group not found")
		return
	}
	if !s.canEditBookmark(ctx.User, ownerUID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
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
		_, e := s.store.SQL.Exec(`UPDATE groups SET is_locked = ?, updated_at = ? WHERE id = ?`, lockInt, nowISO(), id)
		return e
	})
	for _, g := range s.listGroups(ownerUID) {
		if g.ID == id {
			writeJSON(w, http.StatusOK, map[string]any{"group": g})
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDetachGroup(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid group ID")
		return
	}
	var ownerUID int64
	if err := s.store.SQL.QueryRow(`SELECT user_id FROM groups WHERE id = ?`, id).Scan(&ownerUID); err != nil {
		writeErr(w, http.StatusNotFound, "Group not found")
		return
	}
	if !s.canEditBookmark(ctx.User, ownerUID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE groups SET source_group_id = NULL, updated_at = ? WHERE id = ?`, nowISO(), id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleDeleteGroup(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "Invalid group ID")
		return
	}
	var ownerUID int64
	var isLocked int
	if err := s.store.SQL.QueryRow(`SELECT user_id, is_locked FROM groups WHERE id = ?`, id).Scan(&ownerUID, &isLocked); err != nil {
		writeErr(w, http.StatusNotFound, "Group not found")
		return
	}
	if !s.canEditBookmark(ctx.User, ownerUID) {
		writeErr(w, http.StatusForbidden, "Permission denied")
		return
	}
	if isLocked != 0 {
		writeErr(w, http.StatusForbidden, "该分组已锁定禁止删除，请先解锁")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE group_id = ?`, id)
		_, _ = s.store.SQL.Exec(`UPDATE groups SET parent_id = NULL WHERE parent_id = ?`, id)
		_, e := s.store.SQL.Exec(`DELETE FROM groups WHERE id = ?`, id)
		return e
	})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// Helper used by quality auto-score & MCP
func computeAutoRating(b ResolvedBookmark) (int, string) {
	if b.HealthStatus == "unreachable" {
		return 1, "规则评分：链接不可达，建议核查或归档"
	}
	score := 1.8
	var sigs []string
	switch b.HealthStatus {
	case "ok":
		score += 0.6
		sigs = append(sigs, "可达")
	case "degraded":
		score += 0.3
		sigs = append(sigs, "部分线路异常")
	default:
		sigs = append(sigs, "待探测")
	}
	if strings.HasPrefix(strings.ToLower(b.URL), "https://") {
		score += 0.3
		sigs = append(sigs, "HTTPS")
	}
	if len(strings.TrimSpace(b.Description)) >= 10 {
		score += 0.5
		sigs = append(sigs, "描述完整")
	}
	if len(b.GroupIDs) >= 1 {
		score += 0.2
	}
	if b.ClickCount >= 350 {
		score += 1.5
		sigs = append(sigs, fmt.Sprintf("极高频访问 (%d 次)", b.ClickCount))
	} else if b.ClickCount >= 180 {
		score += 1.0
		sigs = append(sigs, fmt.Sprintf("高频访问 (%d 次)", b.ClickCount))
	} else if b.ClickCount >= 50 {
		score += 0.5
		sigs = append(sigs, fmt.Sprintf("常用访问 (%d 次)", b.ClickCount))
	}
	r := int(score + 0.5)
	if r < 1 {
		r = 1
	}
	if r > 5 {
		r = 5
	}
	if r == 5 && !(b.HealthStatus == "ok" && b.ClickCount >= 350 && len(strings.TrimSpace(b.Description)) >= 10) {
		r = 4
	}
	sort.Strings(sigs)
	return r, "规则评分：" + strings.Join(sigs, "、")
}
