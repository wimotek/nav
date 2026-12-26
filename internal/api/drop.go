package api

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	dropGuestCookieName     = "nav_drop_guest"
	dropGuestCookieMaxAge   = 7 * 24 * 3600
	dropMaxSingleUploadSize = 64 * 1024 * 1024
	dropMaxChunkSize        = 10 * 1024 * 1024
)

// ============================================================
// DATA MODELS & POLICY DEFINITIONS
// ============================================================

type DropMountInfo struct {
	ID              int64  `json:"id"`
	Name            string `json:"name"`
	Driver          string `json:"driver"`
	MountPath       string `json:"mount_path"`
	Endpoint        string `json:"endpoint"`
	Bucket          string `json:"bucket"`
	Region          string `json:"region"`
	AccessKeyMasked string `json:"access_key_masked"`
	UserDirTemplate string `json:"user_dir_template"`
	IsDefault       bool   `json:"is_default"`
	Enabled         bool   `json:"enabled"`
	MaxStorageMB    int    `json:"max_storage_mb"`
	Note            string `json:"note"`
	ItemCount       int    `json:"item_count"`
	UsedBytes       int64  `json:"used_bytes"`
	CreatedAt       string `json:"created_at"`
	UpdatedAt       string `json:"updated_at"`
}

type dropMountRecord struct {
	ID              int64
	Name            string
	Driver          string
	MountPath       string
	Endpoint        string
	Bucket          string
	Region          string
	AccessKey       string
	SecretKey       string
	UserDirTemplate string
	IsDefault       bool
	Enabled         bool
	MaxStorageMB    int
	Note            string
	CreatedAt       string
	UpdatedAt       string
}

type DropTierPolicy struct {
	DailyLimit            int  `json:"daily_limit"`
	MaxActiveItems        int  `json:"max_active_items"`
	MaxFileMB             int  `json:"max_file_mb"`
	MaxTotalMB            int  `json:"max_total_mb"`
	DefaultRetentionHours int  `json:"default_retention_hours"`
	MaxRetentionHours     int  `json:"max_retention_hours"`
	AllowPublicShare      bool `json:"allow_public_share"`
}

type DropGuestPolicy struct {
	Enabled               bool `json:"enabled"`
	AllowFileUpload       bool `json:"allow_file_upload"`
	DailyLimitPerIP       int  `json:"daily_limit_per_ip"`
	MaxActivePerIP        int  `json:"max_active_per_ip"`
	MaxFileMB             int  `json:"max_file_mb"`
	MaxTotalMBPerIP       int  `json:"max_total_mb_per_ip"`
	DefaultRetentionHours int  `json:"default_retention_hours"`
	MaxRetentionHours     int  `json:"max_retention_hours"`
	GlobalMaxItems        int  `json:"global_max_items"`
	GlobalMaxStorageMB    int  `json:"global_max_storage_mb"`
}

type DropTiersMap struct {
	Free       DropTierPolicy `json:"free"`
	Pro        DropTierPolicy `json:"pro"`
	Enterprise DropTierPolicy `json:"enterprise"`
}

type DropGlobalPolicy struct {
	Enabled                 bool            `json:"enabled"`
	CleanupEnabled          bool            `json:"cleanup_enabled"`
	CleanupSchedule         string          `json:"cleanup_schedule"`
	AllowAnonymousShareView bool            `json:"allow_anonymous_share_view"`
	BlockedExtensions       []string        `json:"blocked_extensions"`
	BlockedMimes            []string        `json:"blocked_mimes"`
	PasswordMaxAttempts     int             `json:"password_max_attempts"`
	PasswordLockoutMinutes  int             `json:"password_lockout_minutes"`
	ChunkSizeKB             int             `json:"chunk_size_kb"`
	Guest                   DropGuestPolicy `json:"guest"`
	Tiers                   DropTiersMap    `json:"tiers"`
}

type PublicDropItem struct {
	ID               int64   `json:"id"`
	UserID           int64   `json:"user_id"`
	Username         string  `json:"username"`
	IsGuest          bool    `json:"is_guest"`
	MountID          int64   `json:"mount_id"`
	MountName        string  `json:"mount_name"`
	MountDriver      string  `json:"mount_driver"`
	ShareCode        string  `json:"share_code"`
	PickupCode       string  `json:"pickup_code"`
	Kind             string  `json:"kind"`
	Title            string  `json:"title"`
	TextFormat       string  `json:"text_format"`
	TextPreview      string  `json:"text_preview"`
	TextContent      string  `json:"text_content,omitempty"`
	HTMLContent      string  `json:"html_content,omitempty"`
	OriginalFilename string  `json:"original_filename"`
	VirtualPath      string  `json:"virtual_path"`
	MimeType         string  `json:"mime_type"`
	SizeBytes        int64   `json:"size_bytes"`
	IsPublic         bool    `json:"is_public"`
	HasPassword      bool    `json:"has_password"`
	BurnAfterRead    bool    `json:"burn_after_read"`
	MaxDownloads     int     `json:"max_downloads"`
	DownloadCount    int     `json:"download_count"`
	ViewCount        int     `json:"view_count"`
	ExpiresAt        *string `json:"expires_at"`
	IsExpired        bool    `json:"is_expired"`
	CreatedAt        string  `json:"created_at"`
	UpdatedAt        string  `json:"updated_at"`
}

type dropItemRecord struct {
	ID               int64
	UserID           int64
	Username         string
	GuestTokenHash   string
	ClientIP         string
	MountID          int64
	ShareCode        string
	PickupCode       string
	Kind             string
	Title            string
	TextFormat       string
	TextContent      string
	HTMLContent      string
	OriginalFilename string
	StoredRelPath    string
	VirtualPath      string
	MimeType         string
	SizeBytes        int64
	IsPublic         bool
	PasswordHash     string
	BurnAfterRead    bool
	MaxDownloads     int
	DownloadCount    int
	ViewCount        int
	ExpiresAt        *string
	CreatedAt        string
	UpdatedAt        string
}

type dropUploadSession struct {
	UploadID       string
	UserID         int64
	Username       string
	GuestTokenHash string
	ClientIP       string
	MountID        int64
	Filename       string
	MimeType       string
	TotalSize      int64
	ChunkSize      int
	TotalChunks    int
	UploadedChunks []int
	Title          string
	IsPublic       bool
	PasswordHash   string
	ShareCode      string
	ExpiresInHours *int
	BurnAfterRead  bool
	MaxDownloads   int
	CreatedAt      string
	ExpiresAt      string
}

type DropSummaryPayload struct {
	Enabled         bool            `json:"enabled"`
	IsGuest         bool            `json:"is_guest"`
	GuestEnabled    bool            `json:"guest_enabled"`
	AllowFileUpload bool            `json:"allow_file_upload"`
	GuestToken      string          `json:"guest_token,omitempty"`
	ActiveMount     *DropMountInfo  `json:"active_mount"`
	Mounts          []DropMountInfo `json:"mounts"`
	UserDir         string          `json:"user_dir"`
	Limits          DropTierPolicy  `json:"limits"`
	GlobalPool      *dropGlobalPool `json:"global_pool,omitempty"`
	PolicyHints     dropPolicyHints `json:"policy_hints"`
	Usage           dropUsageInfo   `json:"usage"`
	Items           []PublicDropItem `json:"items"`
}

type dropGlobalPool struct {
	UsedItems int   `json:"used_items"`
	MaxItems  int   `json:"max_items"`
	UsedBytes int64 `json:"used_bytes"`
	MaxBytes  int64 `json:"max_bytes"`
}

type dropPolicyHints struct {
	BlockedExtensions      []string `json:"blocked_extensions"`
	ChunkSizeKB            int      `json:"chunk_size_kb"`
	PasswordMaxAttempts    int      `json:"password_max_attempts"`
	PasswordLockoutMinutes int      `json:"password_lockout_minutes"`
}

type dropUsageInfo struct {
	TodayCount  int   `json:"today_count"`
	ActiveCount int   `json:"active_count"`
	TotalBytes  int64 `json:"total_bytes"`
}

type DropShareLookup struct {
	Code               string  `json:"code"`
	PickupCode         string  `json:"pickup_code"`
	Kind               string  `json:"kind"`
	Title              string  `json:"title"`
	OwnerUsername      string  `json:"owner_username"`
	OriginalFilename   string  `json:"original_filename"`
	MimeType           string  `json:"mime_type"`
	SizeBytes          int64   `json:"size_bytes"`
	HasPassword        bool    `json:"has_password"`
	BurnAfterRead      bool    `json:"burn_after_read"`
	RequiresBurnConfirm bool   `json:"requires_burn_confirm,omitempty"`
	Burned             bool    `json:"burned,omitempty"`
	Unlocked           bool    `json:"unlocked"`
	TextFormat         string  `json:"text_format,omitempty"`
	TextContent        string  `json:"text_content,omitempty"`
	HTMLContent        string  `json:"html_content,omitempty"`
	DownloadCount      int     `json:"download_count"`
	MaxDownloads       int     `json:"max_downloads"`
	ViewCount          int     `json:"view_count"`
	ExpiresAt          *string `json:"expires_at"`
	CreatedAt          string  `json:"created_at"`
	AccessToken        string  `json:"access_token,omitempty"`
}

type DropUploadInitResponse struct {
	UploadID          string `json:"upload_id"`
	ChunkSize         int    `json:"chunk_size"`
	TotalChunks       int    `json:"total_chunks"`
	UploadedChunks    []int  `json:"uploaded_chunks"`
	DirectMode        string `json:"direct_mode"`
	PresignedEndpoint string `json:"presigned_endpoint,omitempty"`
	MountName         string `json:"mount_name"`
	TargetVirtualPath string `json:"target_virtual_path"`
	ExpiresAt         string `json:"expires_at"`
}

type dropActor struct {
	IsGuest        bool
	User           *UserRecord
	GuestTokenHash string
	RawGuestToken  string
	ClientIP       string
}

// ============================================================
// DEFAULT POLICY & NORMALIZATION
// ============================================================

var (
	dropDefaultBlockedExts = []string{
		".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".pif", ".vbs", ".vbe",
		".js", ".jse", ".wsf", ".wsh", ".ps1", ".psm1", ".sh", ".bash", ".zsh",
		".dll", ".so", ".dylib", ".app", ".dmg", ".pkg", ".deb", ".rpm", ".apk",
		".jar", ".hta", ".cpl", ".reg", ".inf", ".lnk", ".php", ".jsp", ".asp", ".aspx",
	}
	dropDefaultBlockedMimes = []string{
		"application/x-msdownload",
		"application/x-dosexec",
		"application/x-executable",
		"application/x-mach-binary",
		"application/x-sh",
		"application/x-csh",
		"application/x-bat",
		"application/x-msi",
		"application/vnd.microsoft.portable-executable",
		"application/java-archive",
		"text/x-shellscript",
		"text/x-php",
	}

	dropGuestTokenHexRe   = regexp.MustCompile(`^[a-fA-F0-9]{32,128}$`)
	dropShareCodeCleanRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{4,32}$`)
	dropHexIDRe           = regexp.MustCompile(`^[a-fA-F0-9]{16,64}$`)
	dropUnsafeSegmentRe   = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
	dropMultiSlashRe      = regexp.MustCompile(`/+`)
	dropDangerousBlockRes = compileDangerousBlockRegexes([]string{
		"script", "style", "iframe", "object", "embed", "form", "svg", "math",
		"meta", "link", "base", "input", "textarea", "button",
	})
	dropDangerousSingleRe = regexp.MustCompile(`(?is)<(script|style|iframe|object|embed|form|svg|math|meta|link|base|input|textarea|button)\b[^>]*/?>`)
	dropHTMLCommentRe     = regexp.MustCompile(`(?s)<!--.*?-->`)
	dropHTMLTagRe         = regexp.MustCompile(`<(/?)([a-zA-Z0-9-]+)([^>]*)>`)
	dropHrefAttrRe        = regexp.MustCompile(`(?is)\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`)
	dropStyleAttrRe       = regexp.MustCompile(`(?is)\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')`)
	dropColspanAttrRe     = regexp.MustCompile(`(?is)\bcolspan\s*=\s*"?(\d{1,2})"?`)
	dropRowspanAttrRe     = regexp.MustCompile(`(?is)\browspan\s*=\s*"?(\d{1,2})"?`)
	dropUnsafeCSSValRe    = regexp.MustCompile(`(?i)(expression|url\s*\(|javascript:|behavior|@import)`)
	dropSafeCSSValRe      = regexp.MustCompile(`^[a-zA-Z0-9#%(),.\s-]+$`)
	dropPlainStripTagsRe  = regexp.MustCompile(`<[^>]+>`)
	dropPickupDigitsRe    = regexp.MustCompile(`\D+`)

	dropAllowedRichTags = map[string]bool{
		"p": true, "br": true, "div": true, "span": true, "b": true, "strong": true,
		"i": true, "em": true, "u": true, "s": true, "del": true, "mark": true,
		"code": true, "pre": true, "blockquote": true, "ul": true, "ol": true, "li": true,
		"h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true,
		"table": true, "thead": true, "tbody": true, "tr": true, "th": true, "td": true,
		"hr": true, "a": true, "sub": true, "sup": true,
	}
	dropAllowedStyleProps = map[string]bool{
		"font-weight": true, "font-style": true, "text-decoration": true,
		"text-align": true, "white-space": true, "color": true, "background-color": true,
	}
)

func compileDangerousBlockRegexes(tags []string) []*regexp.Regexp {
	res := make([]*regexp.Regexp, 0, len(tags))
	for _, tag := range tags {
		res = append(res, regexp.MustCompile(`(?is)<`+tag+`\b[^>]*>.*?</`+tag+`\s*>`))
	}
	return res
}

func defaultDropPolicy() DropGlobalPolicy {
	return DropGlobalPolicy{
		Enabled:                 true,
		CleanupEnabled:          true,
		CleanupSchedule:         "0 * * * *",
		AllowAnonymousShareView: true,
		BlockedExtensions:       append([]string(nil), dropDefaultBlockedExts...),
		BlockedMimes:            append([]string(nil), dropDefaultBlockedMimes...),
		PasswordMaxAttempts:     5,
		PasswordLockoutMinutes:  15,
		ChunkSizeKB:             1024,
		Guest: DropGuestPolicy{
			Enabled:               true,
			AllowFileUpload:       true,
			DailyLimitPerIP:       3,
			MaxActivePerIP:        3,
			MaxFileMB:             5,
			MaxTotalMBPerIP:       10,
			DefaultRetentionHours: 6,
			MaxRetentionHours:     24,
			GlobalMaxItems:        200,
			GlobalMaxStorageMB:    100,
		},
		Tiers: DropTiersMap{
			Free: DropTierPolicy{
				DailyLimit:            5,
				MaxActiveItems:        15,
				MaxFileMB:             10,
				MaxTotalMB:            50,
				DefaultRetentionHours: 24,
				MaxRetentionHours:     72,
				AllowPublicShare:      true,
			},
			Pro: DropTierPolicy{
				DailyLimit:            50,
				MaxActiveItems:        150,
				MaxFileMB:             50,
				MaxTotalMB:            1024,
				DefaultRetentionHours: 168,
				MaxRetentionHours:     720,
				AllowPublicShare:      true,
			},
			Enterprise: DropTierPolicy{
				DailyLimit:            0,
				MaxActiveItems:        0,
				MaxFileMB:             200,
				MaxTotalMB:            0,
				DefaultRetentionHours: 720,
				MaxRetentionHours:     0,
				AllowPublicShare:      true,
			},
		},
	}
}

func clampIntRange(v, minV, maxV int) int {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

func normalizeDropTier(in, fb DropTierPolicy) DropTierPolicy {
	out := DropTierPolicy{
		DailyLimit:            clampIntRange(in.DailyLimit, 0, 100000),
		MaxActiveItems:        clampIntRange(in.MaxActiveItems, 0, 100000),
		MaxFileMB:             clampIntRange(in.MaxFileMB, 1, 2048),
		MaxTotalMB:            clampIntRange(in.MaxTotalMB, 0, 1024*1024),
		DefaultRetentionHours: clampIntRange(in.DefaultRetentionHours, 1, 8760),
		MaxRetentionHours:     clampIntRange(in.MaxRetentionHours, 0, 87600),
		AllowPublicShare:      in.AllowPublicShare,
	}
	if out.MaxRetentionHours > 0 && out.DefaultRetentionHours > out.MaxRetentionHours {
		out.DefaultRetentionHours = out.MaxRetentionHours
	}
	if out.MaxFileMB <= 0 {
		out.MaxFileMB = fb.MaxFileMB
	}
	return out
}

func normalizeDropGuestPolicy(in DropGuestPolicy) DropGuestPolicy {
	out := DropGuestPolicy{
		Enabled:               in.Enabled,
		AllowFileUpload:       in.AllowFileUpload,
		DailyLimitPerIP:       clampIntRange(in.DailyLimitPerIP, 1, 500),
		MaxActivePerIP:        clampIntRange(in.MaxActivePerIP, 1, 200),
		MaxFileMB:             clampIntRange(in.MaxFileMB, 1, 100),
		MaxTotalMBPerIP:       clampIntRange(in.MaxTotalMBPerIP, 1, 1024),
		DefaultRetentionHours: clampIntRange(in.DefaultRetentionHours, 1, 168),
		MaxRetentionHours:     clampIntRange(in.MaxRetentionHours, 1, 168),
		GlobalMaxItems:        clampIntRange(in.GlobalMaxItems, 10, 50000),
		GlobalMaxStorageMB:    clampIntRange(in.GlobalMaxStorageMB, 10, 50000),
	}
	if out.DefaultRetentionHours > out.MaxRetentionHours {
		out.DefaultRetentionHours = out.MaxRetentionHours
	}
	return out
}

func normalizeDropPolicy(raw *DropGlobalPolicy) DropGlobalPolicy {
	def := defaultDropPolicy()
	if raw == nil {
		return def
	}
	out := *raw
	if strings.TrimSpace(out.CleanupSchedule) == "" {
		out.CleanupSchedule = def.CleanupSchedule
	}
	if out.BlockedExtensions == nil {
		out.BlockedExtensions = def.BlockedExtensions
	} else {
		cleaned := make([]string, 0, len(out.BlockedExtensions))
		seen := map[string]bool{}
		for _, ext := range out.BlockedExtensions {
			e := strings.ToLower(strings.TrimSpace(ext))
			if e == "" {
				continue
			}
			if !strings.HasPrefix(e, ".") {
				e = "." + e
			}
			if !seen[e] {
				seen[e] = true
				cleaned = append(cleaned, e)
			}
		}
		out.BlockedExtensions = cleaned
	}
	if out.BlockedMimes == nil {
		out.BlockedMimes = def.BlockedMimes
	} else {
		cleaned := make([]string, 0, len(out.BlockedMimes))
		seen := map[string]bool{}
		for _, m := range out.BlockedMimes {
			v := strings.ToLower(strings.TrimSpace(m))
			if v != "" && !seen[v] {
				seen[v] = true
				cleaned = append(cleaned, v)
			}
		}
		out.BlockedMimes = cleaned
	}
	out.PasswordMaxAttempts = clampIntRange(out.PasswordMaxAttempts, 1, 50)
	if raw.PasswordMaxAttempts <= 0 {
		out.PasswordMaxAttempts = def.PasswordMaxAttempts
	}
	out.PasswordLockoutMinutes = clampIntRange(out.PasswordLockoutMinutes, 1, 1440)
	if raw.PasswordLockoutMinutes <= 0 {
		out.PasswordLockoutMinutes = def.PasswordLockoutMinutes
	}
	out.ChunkSizeKB = clampIntRange(out.ChunkSizeKB, 256, 8192)
	if raw.ChunkSizeKB <= 0 {
		out.ChunkSizeKB = def.ChunkSizeKB
	}
	out.Guest = normalizeDropGuestPolicy(out.Guest)
	out.Tiers.Free = normalizeDropTier(out.Tiers.Free, def.Tiers.Free)
	out.Tiers.Pro = normalizeDropTier(out.Tiers.Pro, def.Tiers.Pro)
	out.Tiers.Enterprise = normalizeDropTier(out.Tiers.Enterprise, def.Tiers.Enterprise)
	return out
}

func guestPolicyToTierLimits(g DropGuestPolicy) DropTierPolicy {
	return DropTierPolicy{
		DailyLimit:            g.DailyLimitPerIP,
		MaxActiveItems:        g.MaxActivePerIP,
		MaxFileMB:             g.MaxFileMB,
		MaxTotalMB:            g.MaxTotalMBPerIP,
		DefaultRetentionHours: g.DefaultRetentionHours,
		MaxRetentionHours:     g.MaxRetentionHours,
		AllowPublicShare:      true,
	}
}

func (s *Server) getDropPolicy() DropGlobalPolicy {
	kv := s.loadSettingsKV()
	raw, ok := kv["drop_policy_json"]
	if !ok || strings.TrimSpace(raw) == "" {
		return defaultDropPolicy()
	}
	// Start from defaults so newly added fields (like guest) get safe defaults on upgrade
	parsed := defaultDropPolicy()
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return defaultDropPolicy()
	}
	return normalizeDropPolicy(&parsed)
}

func (s *Server) saveDropPolicy(p DropGlobalPolicy) (DropGlobalPolicy, error) {
	norm := normalizeDropPolicy(&p)
	b, err := json.Marshal(norm)
	if err != nil {
		return norm, err
	}
	if err := s.setSettingKV(map[string]string{"drop_policy_json": string(b)}); err != nil {
		return norm, err
	}
	enabledInt := 0
	if norm.CleanupEnabled {
		enabledInt = 1
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE cron_jobs SET enabled = ?, schedule = ? WHERE id = 'drop_cleanup'`,
			enabledInt, norm.CleanupSchedule,
		)
		return e
	})
	return norm, nil
}

// ============================================================
// PATH SAFETY, SANITIZATION, CODES & TOKENS
// ============================================================

func (s *Server) dropStorageRoot() string {
	return filepath.Join(s.cfg.DataDir, "drop-storage")
}

func safeJoinUnder(root string, relParts ...string) (string, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	elems := append([]string{absRoot}, relParts...)
	target := filepath.Clean(filepath.Join(elems...))
	absTarget, err := filepath.Abs(target)
	if err != nil {
		return "", err
	}
	if absTarget != absRoot && !strings.HasPrefix(absTarget, absRoot+string(os.PathSeparator)) {
		return "", fmt.Errorf("path escapes storage root")
	}
	return absTarget, nil
}

func sanitizeDropSegment(raw, fallback string) string {
	cleaned := dropUnsafeSegmentRe.ReplaceAllString(strings.TrimSpace(raw), "_")
	cleaned = strings.Trim(cleaned, "._-")
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		return fallback
	}
	if len(cleaned) > 48 {
		cleaned = cleaned[:48]
	}
	return cleaned
}

func sanitizeDropFilename(raw string) string {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	if base == "" || base == "." || base == "/" || base == ".." {
		return "upload.bin"
	}
	// Strip control chars and dangerous characters while preserving unicode names
	var b strings.Builder
	for _, r := range base {
		if r < 32 || r == '/' || r == '\\' || r == ':' || r == '*' || r == '?' || r == '"' || r == '<' || r == '>' || r == '|' {
			b.WriteRune('_')
		} else {
			b.WriteRune(r)
		}
	}
	out := strings.TrimSpace(b.String())
	if out == "" || out == "." || out == ".." {
		return "upload.bin"
	}
	runes := []rune(out)
	if len(runes) > 120 {
		ext := filepath.Ext(out)
		stem := strings.TrimSuffix(out, ext)
		sRunes := []rune(stem)
		if len(sRunes) > 100 {
			sRunes = sRunes[:100]
		}
		out = string(sRunes) + ext
	}
	return out
}

func normalizeMountPath(raw string) string {
	p := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if p == "" {
		return "/drop"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	p = dropMultiSlashRe.ReplaceAllString(p, "/")
	if len(p) > 1 {
		p = strings.TrimRight(p, "/")
	}
	if strings.Contains(p, "..") {
		return "/drop"
	}
	return p
}

func resolveUserExclusiveDir(mountPath, template string, userID int64, username string) (virtualDir, relSubdir string) {
	safeUser := sanitizeDropSegment(strings.ToLower(username), fmt.Sprintf("u%d", userID))
	tpl := strings.TrimSpace(template)
	if tpl == "" {
		tpl = "{username}"
	}
	rendered := strings.NewReplacer(
		"{username}", safeUser,
		"{user_id}", strconv.FormatInt(userID, 10),
	).Replace(tpl)
	parts := strings.Split(strings.ReplaceAll(rendered, "\\", "/"), "/")
	cleanParts := make([]string, 0, len(parts))
	for _, p := range parts {
		if strings.TrimSpace(p) == "" {
			continue
		}
		cleanParts = append(cleanParts, sanitizeDropSegment(p, safeUser))
	}
	if len(cleanParts) == 0 {
		cleanParts = []string{safeUser}
	}
	relSubdir = strings.Join(cleanParts, "/")
	mp := normalizeMountPath(mountPath)
	if mp == "/" {
		virtualDir = "/" + relSubdir
	} else {
		virtualDir = mp + "/" + relSubdir
	}
	return virtualDir, relSubdir
}

func resolveGuestExclusiveDir(mountPath, guestTokenHash string) (virtualDir, relSubdir string) {
	shortHex := sanitizeDropSegment(strings.ToLower(guestTokenHash), "anon")
	if len(shortHex) > 12 {
		shortHex = shortHex[:12]
	}
	relSubdir = "_guest/" + shortHex
	mp := normalizeMountPath(mountPath)
	if mp == "/" {
		virtualDir = "/" + relSubdir
	} else {
		virtualDir = mp + "/" + relSubdir
	}
	return virtualDir, relSubdir
}

func sanitizeInlineCSS(rawStyle string) string {
	var safeParts []string
	for _, decl := range strings.Split(rawStyle, ";") {
		idx := strings.IndexByte(decl, ':')
		if idx <= 0 {
			continue
		}
		prop := strings.ToLower(strings.TrimSpace(decl[:idx]))
		val := strings.TrimSpace(decl[idx+1:])
		if !dropAllowedStyleProps[prop] || val == "" {
			continue
		}
		if dropUnsafeCSSValRe.MatchString(val) || !dropSafeCSSValRe.MatchString(val) {
			continue
		}
		safeParts = append(safeParts, prop+": "+val)
	}
	return strings.Join(safeParts, "; ")
}

func escapeRichAttr(val string) string {
	r := strings.ReplaceAll(val, `"`, `&quot;`)
	r = strings.ReplaceAll(r, "<", "&lt;")
	r = strings.ReplaceAll(r, ">", "&gt;")
	return r
}

func sanitizeRichHTML(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	for _, re := range dropDangerousBlockRes {
		s = re.ReplaceAllString(s, "")
	}
	s = dropDangerousSingleRe.ReplaceAllString(s, "")
	s = dropHTMLCommentRe.ReplaceAllString(s, "")
	s = dropHTMLTagRe.ReplaceAllStringFunc(s, func(match string) string {
		parts := dropHTMLTagRe.FindStringSubmatch(match)
		if len(parts) != 4 {
			return ""
		}
		slash := parts[1]
		tag := strings.ToLower(parts[2])
		rawAttrs := parts[3]
		if !dropAllowedRichTags[tag] {
			return ""
		}
		if slash != "" {
			return "</" + tag + ">"
		}
		var kept []string
		if tag == "a" {
			if m := dropHrefAttrRe.FindStringSubmatch(rawAttrs); len(m) == 4 {
				href := m[1]
				if href == "" {
					href = m[2]
				}
				if href == "" {
					href = m[3]
				}
				href = strings.TrimSpace(href)
				lowHref := strings.ToLower(href)
				if strings.HasPrefix(lowHref, "http://") || strings.HasPrefix(lowHref, "https://") || strings.HasPrefix(lowHref, "mailto:") {
					kept = append(kept, `href="`+escapeRichAttr(href)+`"`, `target="_blank"`, `rel="noopener noreferrer nofollow"`)
				}
			}
		}
		if tag == "td" || tag == "th" {
			if m := dropColspanAttrRe.FindStringSubmatch(rawAttrs); len(m) == 2 {
				kept = append(kept, `colspan="`+m[1]+`"`)
			}
			if m := dropRowspanAttrRe.FindStringSubmatch(rawAttrs); len(m) == 2 {
				kept = append(kept, `rowspan="`+m[1]+`"`)
			}
		}
		if m := dropStyleAttrRe.FindStringSubmatch(rawAttrs); len(m) == 3 {
			rawStyle := m[1]
			if rawStyle == "" {
				rawStyle = m[2]
			}
			if safeStyle := sanitizeInlineCSS(rawStyle); safeStyle != "" {
				kept = append(kept, `style="`+escapeRichAttr(safeStyle)+`"`)
			}
		}
		attrStr := ""
		if len(kept) > 0 {
			attrStr = " " + strings.Join(kept, " ")
		}
		if tag == "br" || tag == "hr" {
			return "<" + tag + " />"
		}
		return "<" + tag + attrStr + ">"
	})
	return strings.TrimSpace(s)
}

func extractPlainPreview(textContent, htmlContent string) string {
	src := strings.TrimSpace(textContent)
	if src == "" && strings.TrimSpace(htmlContent) != "" {
		src = strings.TrimSpace(dropPlainStripTagsRe.ReplaceAllString(htmlContent, " "))
	}
	src = strings.Join(strings.Fields(src), " ")
	runes := []rune(src)
	if len(runes) > 160 {
		return string(runes[:160]) + "…"
	}
	return src
}

func isExecutableOrBlockedFile(filename, mimeType string, policy DropGlobalPolicy) (bool, string) {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(filename)))
	for _, blocked := range policy.BlockedExtensions {
		if ext != "" && ext == strings.ToLower(strings.TrimSpace(blocked)) {
			return true, fmt.Sprintf("安全策略禁止上传可执行或脚本文件 (%s)", ext)
		}
	}
	lowMime := strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	for _, bm := range policy.BlockedMimes {
		if lowMime != "" && lowMime == strings.ToLower(strings.TrimSpace(bm)) {
			return true, fmt.Sprintf("安全策略禁止上传该文件类型 (%s)", lowMime)
		}
	}
	return false, ""
}

func generateDropShareCode() string {
	const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
	var b strings.Builder
	for i := 0; i < 8; i++ {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
		if err != nil {
			b.WriteByte(alphabet[i%len(alphabet)])
			continue
		}
		b.WriteByte(alphabet[n.Int64()])
	}
	return b.String()
}

func generateDropPickupCode() string {
	n, err := rand.Int(rand.Reader, big.NewInt(900000))
	if err != nil {
		return "123456"
	}
	return fmt.Sprintf("%06d", 100000+n.Int64())
}

func normalizePickupCode(raw string) string {
	return dropPickupDigitsRe.ReplaceAllString(strings.TrimSpace(raw), "")
}

func isDropExpired(expiresAt *string) bool {
	if expiresAt == nil || strings.TrimSpace(*expiresAt) == "" {
		return false
	}
	t, err := time.Parse(time.RFC3339, *expiresAt)
	if err != nil {
		return false
	}
	return !t.After(time.Now().UTC())
}

func utcDayKey() string {
	return time.Now().UTC().Format("2006-01-02")
}

func utcDayStartISO() string {
	now := time.Now().UTC()
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	return start.Format(time.RFC3339)
}

func normalizeDropClientIP(raw string) string {
	ip := strings.TrimSpace(raw)
	if ip == "" {
		return "unknown"
	}
	if len(ip) > 64 {
		return ip[:64]
	}
	return ip
}

func maskAccessKey(raw string) string {
	t := strings.TrimSpace(raw)
	if t == "" {
		return ""
	}
	if len(t) <= 6 {
		return "******"
	}
	return t[:3] + "****" + t[len(t)-3:]
}

func safeDecodeHeaderVal(raw string) string {
	if raw == "" {
		return ""
	}
	if dec, err := url.PathUnescape(raw); err == nil {
		return dec
	}
	return raw
}

func (s *Server) signShareAccessToken(shareCode string) string {
	exp := time.Now().UTC().Add(30 * time.Minute).Unix()
	payload := fmt.Sprintf("%s:%d", shareCode, exp)
	mac := hmac.New(sha256.New, s.oauthEncKey)
	mac.Write([]byte("drop-share:" + payload))
	sig := hex.EncodeToString(mac.Sum(nil))
	return base64.RawURLEncoding.EncodeToString([]byte(payload + ":" + sig))
}

func (s *Server) verifyShareAccessToken(shareCode, rawToken string) bool {
	if strings.TrimSpace(rawToken) == "" {
		return false
	}
	decoded, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(rawToken))
	if err != nil {
		return false
	}
	parts := strings.Split(string(decoded), ":")
	if len(parts) != 3 {
		return false
	}
	if parts[0] != shareCode {
		return false
	}
	expUnix, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || time.Now().UTC().Unix() > expUnix {
		return false
	}
	payload := parts[0] + ":" + parts[1]
	mac := hmac.New(sha256.New, s.oauthEncKey)
	mac.Write([]byte("drop-share:" + payload))
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(parts[2]))
}

// ============================================================
// ACTOR RESOLUTION (USER OR ISOLATED GUEST)
// ============================================================

func (s *Server) resolveDropActor(w http.ResponseWriter, r *http.Request) dropActor {
	authCtx := s.authenticate(r)
	if authCtx.User != nil {
		return dropActor{
			IsGuest:  false,
			User:     authCtx.User,
			ClientIP: clientIP(r),
		}
	}

	cookieVal := ""
	if c, err := r.Cookie(dropGuestCookieName); err == nil {
		cookieVal = strings.TrimSpace(c.Value)
	}
	headerVal := strings.TrimSpace(r.Header.Get("X-Drop-Guest-Token"))
	rawToken := cookieVal
	if rawToken == "" {
		rawToken = headerVal
	}
	if !dropGuestTokenHexRe.MatchString(rawToken) {
		rawToken = randomHex(24)
	}
	if cookieVal != rawToken {
		http.SetCookie(w, &http.Cookie{
			Name:     dropGuestCookieName,
			Value:    rawToken,
			Path:     "/",
			HttpOnly: true,
			Secure:   isHTTPSRequest(r),
			SameSite: http.SameSiteLaxMode,
			MaxAge:   dropGuestCookieMaxAge,
			Expires:  time.Now().Add(time.Duration(dropGuestCookieMaxAge) * time.Second),
		})
	}
	return dropActor{
		IsGuest:        true,
		GuestTokenHash: sha256Hex(rawToken),
		RawGuestToken:  rawToken,
		ClientIP:       normalizeDropClientIP(clientIP(r)),
	}
}

func (a dropActor) ownsItem(item *dropItemRecord) bool {
	if !a.IsGuest && a.User != nil {
		if a.User.Role == "owner" || a.User.Role == "admin" {
			return true
		}
		return item.UserID > 0 && item.UserID == a.User.ID
	}
	return item.UserID == 0 && item.GuestTokenHash != "" && item.GuestTokenHash == a.GuestTokenHash
}

func (a dropActor) ownsUpload(sess *dropUploadSession) bool {
	if !a.IsGuest && a.User != nil {
		if a.User.Role == "owner" || a.User.Role == "admin" {
			return true
		}
		return sess.UserID > 0 && sess.UserID == a.User.ID
	}
	return sess.UserID == 0 && sess.GuestTokenHash != "" && sess.GuestTokenHash == a.GuestTokenHash
}

// ============================================================
// QUOTA & MOUNT HELPERS
// ============================================================

func (s *Server) tierLimitsForUser(u *UserRecord, policy DropGlobalPolicy) DropTierPolicy {
	if u.Role == "owner" || u.Tier == "enterprise" {
		return policy.Tiers.Enterprise
	}
	if u.Tier == "pro" {
		return policy.Tiers.Pro
	}
	return policy.Tiers.Free
}

func (s *Server) readDailyDropUsageCount(scopeKey, dayKey string) int {
	var count int
	_ = s.store.SQL.QueryRow(
		`SELECT count FROM drop_daily_usage WHERE scope_key = ? AND day_key = ?`,
		scopeKey, dayKey,
	).Scan(&count)
	return count
}

func (s *Server) recordDailyDropUsageLocked(scopeKey, dayKey string, existingRowsToday int) {
	now := nowISO()
	if res, err := s.store.SQL.Exec(
		`UPDATE drop_daily_usage SET count = count + 1, updated_at = ? WHERE scope_key = ? AND day_key = ?`,
		now, scopeKey, dayKey,
	); err == nil {
		if affected, err2 := res.RowsAffected(); err2 == nil && affected > 0 {
			return
		}
	}
	initial := existingRowsToday
	if initial < 1 {
		initial = 1
	}
	if _, err := s.store.SQL.Exec(
		`INSERT INTO drop_daily_usage (scope_key, day_key, count, updated_at) VALUES (?, ?, ?, ?)`,
		scopeKey, dayKey, initial, now,
	); err != nil {
		// Concurrent insert fallback: retry increment
		_, _ = s.store.SQL.Exec(
			`UPDATE drop_daily_usage SET count = count + 1, updated_at = ? WHERE scope_key = ? AND day_key = ?`,
			now, scopeKey, dayKey,
		)
	}
}

func (s *Server) getUserDropUsage(userID int64) dropUsageInfo {
	var u dropUsageInfo
	now := nowISO()
	dayKey := utcDayKey()
	_ = s.store.SQL.QueryRow(
		`SELECT COUNT(*) FROM drop_items WHERE user_id = ? AND substr(created_at, 1, 10) = ?`,
		userID, dayKey,
	).Scan(&u.TodayCount)
	if ledger := s.readDailyDropUsageCount(fmt.Sprintf("user:%d", userID), dayKey); ledger > u.TodayCount {
		u.TodayCount = ledger
	}
	_ = s.store.SQL.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items
		 WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?)`,
		userID, now,
	).Scan(&u.ActiveCount, &u.TotalBytes)
	return u
}

func (s *Server) getGuestDropUsage(ip string) (ipUsage dropUsageInfo, pool dropGlobalPool) {
	now := nowISO()
	dayKey := utcDayKey()
	cleanIP := normalizeDropClientIP(ip)
	_ = s.store.SQL.QueryRow(
		`SELECT COUNT(*) FROM drop_items WHERE user_id = 0 AND client_ip = ? AND substr(created_at, 1, 10) = ?`,
		cleanIP, dayKey,
	).Scan(&ipUsage.TodayCount)
	if ledger := s.readDailyDropUsageCount("guest:"+cleanIP, dayKey); ledger > ipUsage.TodayCount {
		ipUsage.TodayCount = ledger
	}
	_ = s.store.SQL.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items
		 WHERE user_id = 0 AND client_ip = ? AND (expires_at IS NULL OR expires_at > ?)`,
		cleanIP, now,
	).Scan(&ipUsage.ActiveCount, &ipUsage.TotalBytes)
	_ = s.store.SQL.QueryRow(
		`SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items
		 WHERE user_id = 0 AND (expires_at IS NULL OR expires_at > ?)`,
		now,
	).Scan(&pool.UsedItems, &pool.UsedBytes)
	return ipUsage, pool
}

func (s *Server) checkActorQuota(actor dropActor, policy DropGlobalPolicy, kind string, incomingBytes int64) (bool, string) {
	if !policy.Enabled {
		return false, "管理员已暂停远程投递功能"
	}
	if actor.IsGuest {
		gp := policy.Guest
		if !gp.Enabled {
			return false, "管理员已关闭未登录访客投递，请登录后使用"
		}
		if kind == "file" && !gp.AllowFileUpload {
			return false, "未登录访客当前仅允许文字投递，登录后可上传文件"
		}
		ipUsage, pool := s.getGuestDropUsage(actor.ClientIP)
		if gp.GlobalMaxItems > 0 && pool.UsedItems >= gp.GlobalMaxItems {
			return false, fmt.Sprintf("全站匿名访客暂存池已满（%d/%d 条），请登录账号使用或稍后再试", pool.UsedItems, gp.GlobalMaxItems)
		}
		globalMaxBytes := int64(gp.GlobalMaxStorageMB) * 1024 * 1024
		if globalMaxBytes > 0 && pool.UsedBytes+incomingBytes > globalMaxBytes {
			return false, fmt.Sprintf("全站匿名访客总容量已达上限（%d MB），请登录账号使用", gp.GlobalMaxStorageMB)
		}
		if gp.DailyLimitPerIP > 0 && ipUsage.TodayCount >= gp.DailyLimitPerIP {
			return false, fmt.Sprintf("当前网络今日访客投递次数已达上限（%d/%d 次），登录后可解锁更高额度", ipUsage.TodayCount, gp.DailyLimitPerIP)
		}
		if gp.MaxActivePerIP > 0 && ipUsage.ActiveCount >= gp.MaxActivePerIP {
			return false, fmt.Sprintf("当前网络同时保留的访客投递已达上限（%d/%d 条），请先清理或登录账号", ipUsage.ActiveCount, gp.MaxActivePerIP)
		}
		maxFileBytes := int64(gp.MaxFileMB) * 1024 * 1024
		if maxFileBytes > 0 && incomingBytes > maxFileBytes {
			return false, fmt.Sprintf("未登录访客单次大小不能超过 %d MB，登录后可提升上限", gp.MaxFileMB)
		}
		maxTotalBytes := int64(gp.MaxTotalMBPerIP) * 1024 * 1024
		if maxTotalBytes > 0 && ipUsage.TotalBytes+incomingBytes > maxTotalBytes {
			return false, fmt.Sprintf("当前网络访客暂存总量不能超过 %d MB，请先删除旧记录或登录账号", gp.MaxTotalMBPerIP)
		}
		return true, ""
	}

	limits := s.tierLimitsForUser(actor.User, policy)
	usage := s.getUserDropUsage(actor.User.ID)
	if limits.DailyLimit > 0 && usage.TodayCount >= limits.DailyLimit {
		return false, fmt.Sprintf("今日投递次数已达等级上限（%d/%d 次）", usage.TodayCount, limits.DailyLimit)
	}
	if limits.MaxActiveItems > 0 && usage.ActiveCount >= limits.MaxActiveItems {
		return false, fmt.Sprintf("当前保留条目已达等级上限（%d/%d 条），请先删除旧投递", usage.ActiveCount, limits.MaxActiveItems)
	}
	maxFileBytes := int64(limits.MaxFileMB) * 1024 * 1024
	if maxFileBytes > 0 && incomingBytes > maxFileBytes {
		return false, fmt.Sprintf("单文件大小超过当前等级限制（最大 %d MB）", limits.MaxFileMB)
	}
	maxTotalBytes := int64(limits.MaxTotalMB) * 1024 * 1024
	if maxTotalBytes > 0 && usage.TotalBytes+incomingBytes > maxTotalBytes {
		return false, fmt.Sprintf("专属目录总容量超过等级上限（最大 %d MB），请清理旧文件后再上传", limits.MaxTotalMB)
	}
	return true, ""
}

func (s *Server) computeDropExpiry(actor dropActor, policy DropGlobalPolicy, requestedHours *int) *string {
	var defH, maxH int
	if actor.IsGuest {
		defH = policy.Guest.DefaultRetentionHours
		maxH = policy.Guest.MaxRetentionHours
	} else {
		lim := s.tierLimitsForUser(actor.User, policy)
		defH = lim.DefaultRetentionHours
		maxH = lim.MaxRetentionHours
	}
	hours := defH
	if requestedHours != nil {
		if *requestedHours == 0 && !actor.IsGuest && maxH == 0 {
			return nil // permanent allowed only for enterprise when explicitly requested 0
		}
		if *requestedHours > 0 {
			hours = *requestedHours
		}
	}
	if maxH > 0 && hours > maxH {
		hours = maxH
	}
	if hours <= 0 {
		hours = 24
	}
	exp := time.Now().UTC().Add(time.Duration(hours) * time.Hour).Format(time.RFC3339)
	return &exp
}

func (s *Server) listDropMounts(onlyEnabled bool) []dropMountRecord {
	q := `SELECT id, name, driver, mount_path, endpoint, bucket, region, access_key, secret_key, user_dir_template, is_default, enabled, max_storage_mb, note, created_at, updated_at FROM drop_mounts`
	if onlyEnabled {
		q += ` WHERE enabled = 1`
	}
	q += ` ORDER BY is_default DESC, id ASC`
	rows, err := s.store.SQL.Query(q)
	if err != nil {
		return []dropMountRecord{}
	}
	defer rows.Close()
	out := make([]dropMountRecord, 0)
	for rows.Next() {
		var m dropMountRecord
		var isDef, en int
		if rows.Scan(&m.ID, &m.Name, &m.Driver, &m.MountPath, &m.Endpoint, &m.Bucket, &m.Region,
			&m.AccessKey, &m.SecretKey, &m.UserDirTemplate, &isDef, &en, &m.MaxStorageMB, &m.Note,
			&m.CreatedAt, &m.UpdatedAt) == nil {
			m.IsDefault = isDef != 0
			m.Enabled = en != 0
			out = append(out, m)
		}
	}
	return out
}

func (s *Server) mountStatsMap() map[int64][2]int64 {
	res := make(map[int64][2]int64)
	rows, err := s.store.SQL.Query(`SELECT mount_id, COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items GROUP BY mount_id`)
	if err != nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var mid, cnt, bytes int64
		if rows.Scan(&mid, &cnt, &bytes) == nil {
			res[mid] = [2]int64{cnt, bytes}
		}
	}
	return res
}

func toPublicMount(m dropMountRecord, stats map[int64][2]int64) DropMountInfo {
	st := stats[m.ID]
	return DropMountInfo{
		ID:              m.ID,
		Name:            m.Name,
		Driver:          m.Driver,
		MountPath:       m.MountPath,
		Endpoint:        m.Endpoint,
		Bucket:          m.Bucket,
		Region:          m.Region,
		AccessKeyMasked: maskAccessKey(m.AccessKey),
		UserDirTemplate: m.UserDirTemplate,
		IsDefault:       m.IsDefault,
		Enabled:         m.Enabled,
		MaxStorageMB:    m.MaxStorageMB,
		Note:            m.Note,
		ItemCount:       int(st[0]),
		UsedBytes:       st[1],
		CreatedAt:       m.CreatedAt,
		UpdatedAt:       m.UpdatedAt,
	}
}

func (s *Server) resolveActiveMount(mountID *int64) (*dropMountRecord, error) {
	mounts := s.listDropMounts(true)
	if len(mounts) == 0 {
		return nil, fmt.Errorf("管理员尚未启用任何可用的存储挂载点")
	}
	if mountID != nil && *mountID > 0 {
		for i := range mounts {
			if mounts[i].ID == *mountID {
				return &mounts[i], nil
			}
		}
		return nil, fmt.Errorf("所选挂载点不存在或已被禁用")
	}
	return &mounts[0], nil
}

const dropItemSelectCols = `id, user_id, username, guest_token_hash, client_ip, mount_id, share_code, pickup_code, kind, title, text_format, text_content, html_content, original_filename, stored_rel_path, virtual_path, mime_type, size_bytes, is_public, password_hash, burn_after_read, max_downloads, download_count, view_count, expires_at, created_at, updated_at`

func scanDropItem(row interface{ Scan(...any) error }) (*dropItemRecord, error) {
	var it dropItemRecord
	var isPub, burn int
	var exp sql.NullString
	err := row.Scan(
		&it.ID, &it.UserID, &it.Username, &it.GuestTokenHash, &it.ClientIP, &it.MountID,
		&it.ShareCode, &it.PickupCode, &it.Kind, &it.Title, &it.TextFormat,
		&it.TextContent, &it.HTMLContent, &it.OriginalFilename, &it.StoredRelPath, &it.VirtualPath,
		&it.MimeType, &it.SizeBytes, &isPub, &it.PasswordHash, &burn,
		&it.MaxDownloads, &it.DownloadCount, &it.ViewCount, &exp, &it.CreatedAt, &it.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	it.IsPublic = isPub != 0
	it.BurnAfterRead = burn != 0
	if exp.Valid && exp.String != "" {
		v := exp.String
		it.ExpiresAt = &v
	}
	return &it, nil
}

func toPublicDropItem(it *dropItemRecord, mountsByID map[int64]dropMountRecord, includeContent bool) PublicDropItem {
	m := mountsByID[it.MountID]
	mName := m.Name
	if mName == "" {
		mName = fmt.Sprintf("挂载 #%d", it.MountID)
	}
	mDrv := m.Driver
	if mDrv == "" {
		mDrv = "local"
	}
	p := PublicDropItem{
		ID:               it.ID,
		UserID:           it.UserID,
		Username:         it.Username,
		IsGuest:          it.UserID == 0,
		MountID:          it.MountID,
		MountName:        mName,
		MountDriver:      mDrv,
		ShareCode:        it.ShareCode,
		PickupCode:       it.PickupCode,
		Kind:             it.Kind,
		Title:            it.Title,
		TextFormat:       it.TextFormat,
		TextPreview:      extractPlainPreview(it.TextContent, it.HTMLContent),
		OriginalFilename: it.OriginalFilename,
		VirtualPath:      it.VirtualPath,
		MimeType:         it.MimeType,
		SizeBytes:        it.SizeBytes,
		IsPublic:         it.IsPublic,
		HasPassword:      strings.TrimSpace(it.PasswordHash) != "",
		BurnAfterRead:    it.BurnAfterRead,
		MaxDownloads:     it.MaxDownloads,
		DownloadCount:    it.DownloadCount,
		ViewCount:        it.ViewCount,
		ExpiresAt:        it.ExpiresAt,
		IsExpired:        isDropExpired(it.ExpiresAt),
		CreatedAt:        it.CreatedAt,
		UpdatedAt:        it.UpdatedAt,
	}
	if includeContent && it.Kind == "text" {
		p.TextContent = it.TextContent
		p.HTMLContent = it.HTMLContent
	}
	return p
}

func (s *Server) mountsByIDMap() map[int64]dropMountRecord {
	all := s.listDropMounts(false)
	out := make(map[int64]dropMountRecord, len(all))
	for _, m := range all {
		out[m.ID] = m
	}
	return out
}

func (s *Server) allocateUniqueShareCode(requested string, isGuest bool) (string, error) {
	if !isGuest && strings.TrimSpace(requested) != "" {
		cand := strings.TrimSpace(requested)
		if !dropShareCodeCleanRe.MatchString(cand) {
			return "", fmt.Errorf("自定义短码需为 4-32 位字母、数字、下划线或连字符")
		}
		var exists int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_items WHERE share_code = ?`, cand).Scan(&exists)
		if exists > 0 {
			return "", fmt.Errorf("该自定义短码已被占用，请换一个")
		}
		return cand, nil
	}
	for i := 0; i < 8; i++ {
		cand := generateDropShareCode()
		var exists int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_items WHERE share_code = ?`, cand).Scan(&exists)
		if exists == 0 {
			return cand, nil
		}
	}
	return randomHex(6), nil
}

func (s *Server) allocateUniquePickupCode() string {
	for i := 0; i < 12; i++ {
		cand := generateDropPickupCode()
		var exists int
		_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_items WHERE pickup_code = ?`, cand).Scan(&exists)
		if exists == 0 {
			return cand
		}
	}
	return generateDropPickupCode()
}

func (s *Server) removeDropPhysicalFile(storedRelPath string) {
	rel := strings.TrimSpace(storedRelPath)
	if rel == "" {
		return
	}
	full, err := safeJoinUnder(s.dropStorageRoot(), rel)
	if err != nil {
		return
	}
	_ = os.Remove(full)
}

func (s *Server) removeUploadChunksDir(uploadID string) {
	if !dropHexIDRe.MatchString(uploadID) {
		return
	}
	dir, err := safeJoinUnder(s.dropStorageRoot(), "_chunks", uploadID)
	if err != nil {
		return
	}
	_ = os.RemoveAll(dir)
}

// ============================================================
// OPPORTUNISTIC GUEST CLEANUP & SCHEDULED / ADMIN CLEANUP
// ============================================================

func (s *Server) purgeExpiredGuestItems() (int, int64) {
	now := nowISO()
	type expRow struct {
		id      int64
		relPath string
		size    int64
	}
	rows, err := s.store.SQL.Query(
		`SELECT id, stored_rel_path, size_bytes FROM drop_items WHERE user_id = 0 AND expires_at IS NOT NULL AND expires_at <= ?`,
		now,
	)
	if err != nil {
		return 0, 0
	}
	list := make([]expRow, 0)
	for rows.Next() {
		var r expRow
		if rows.Scan(&r.id, &r.relPath, &r.size) == nil {
			list = append(list, r)
		}
	}
	_ = rows.Close()

	if len(list) == 0 {
		return 0, 0
	}
	var freed int64
	_ = s.store.WithWriteLock(func() error {
		for _, r := range list {
			_, _ = s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, r.id)
			freed += r.size
		}
		_, _ = s.store.SQL.Exec(`DELETE FROM drop_upload_sessions WHERE user_id = 0 AND expires_at <= ?`, now)
		return nil
	})
	for _, r := range list {
		s.removeDropPhysicalFile(r.relPath)
	}
	return len(list), freed
}

func (s *Server) purgeAllGuestItems() (purgedItems int, freedBytes int64, summary string) {
	type gRow struct {
		id      int64
		relPath string
		size    int64
	}
	rows, err := s.store.SQL.Query(`SELECT id, stored_rel_path, size_bytes FROM drop_items WHERE user_id = 0`)
	list := make([]gRow, 0)
	if err == nil {
		for rows.Next() {
			var r gRow
			if rows.Scan(&r.id, &r.relPath, &r.size) == nil {
				list = append(list, r)
			}
		}
		_ = rows.Close()
	}

	uploadIDs := make([]string, 0)
	if uRows, uErr := s.store.SQL.Query(`SELECT upload_id FROM drop_upload_sessions WHERE user_id = 0`); uErr == nil {
		for uRows.Next() {
			var uid string
			if uRows.Scan(&uid) == nil {
				uploadIDs = append(uploadIDs, uid)
			}
		}
		_ = uRows.Close()
	}

	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM drop_items WHERE user_id = 0`)
		_, _ = s.store.SQL.Exec(`DELETE FROM drop_upload_sessions WHERE user_id = 0`)
		return nil
	})

	for _, r := range list {
		s.removeDropPhysicalFile(r.relPath)
		freedBytes += r.size
	}
	for _, uid := range uploadIDs {
		s.removeUploadChunksDir(uid)
	}

	// Remove empty _guest subdirectories across all mounts
	mounts := s.listDropMounts(false)
	for _, m := range mounts {
		if gDir, err := safeJoinUnder(s.dropStorageRoot(), fmt.Sprintf("mount_%d", m.ID), "_guest"); err == nil {
			_ = os.RemoveAll(gDir)
		}
	}

	purgedItems = len(list)
	summary = fmt.Sprintf("已清空匿名访客池：%d 条记录，释放 %.2f MB 空间", purgedItems, float64(freedBytes)/(1024*1024))
	return
}

func (s *Server) runDropCleanup() (purgedItems int, freedBytes int64, purgedUploads int, purgedLockouts int, summary string) {
	now := nowISO()
	type expRow struct {
		id      int64
		relPath string
		size    int64
	}
	list := make([]expRow, 0)
	if rows, err := s.store.SQL.Query(
		`SELECT id, stored_rel_path, size_bytes FROM drop_items
		 WHERE (expires_at IS NOT NULL AND expires_at <= ?) OR (max_downloads > 0 AND download_count >= max_downloads)`,
		now,
	); err == nil {
		for rows.Next() {
			var r expRow
			if rows.Scan(&r.id, &r.relPath, &r.size) == nil {
				list = append(list, r)
			}
		}
		_ = rows.Close()
	}

	staleUploads := make([]string, 0)
	if uRows, uErr := s.store.SQL.Query(`SELECT upload_id FROM drop_upload_sessions WHERE expires_at <= ?`, now); uErr == nil {
		for uRows.Next() {
			var uid string
			if uRows.Scan(&uid) == nil {
				staleUploads = append(staleUploads, uid)
			}
		}
		_ = uRows.Close()
	}

	cutoffAttempts := time.Now().UTC().Add(-24 * time.Hour).Format(time.RFC3339)
	_ = s.store.WithWriteLock(func() error {
		for _, r := range list {
			_, _ = s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, r.id)
			freedBytes += r.size
		}
		for _, uid := range staleUploads {
			_, _ = s.store.SQL.Exec(`DELETE FROM drop_upload_sessions WHERE upload_id = ?`, uid)
		}
		if res, err := s.store.SQL.Exec(
			`DELETE FROM drop_share_attempts WHERE (locked_until IS NOT NULL AND locked_until <= ?) OR last_attempt_at <= ?`,
			now, cutoffAttempts,
		); err == nil {
			if n, err2 := res.RowsAffected(); err2 == nil {
				purgedLockouts = int(n)
			}
		}
		staleDayKey := time.Now().UTC().AddDate(0, 0, -30).Format("2006-01-02")
		_, _ = s.store.SQL.Exec(`DELETE FROM drop_daily_usage WHERE day_key < ?`, staleDayKey)
		return nil
	})

	for _, r := range list {
		s.removeDropPhysicalFile(r.relPath)
	}
	for _, uid := range staleUploads {
		s.removeUploadChunksDir(uid)
	}
	purgedItems = len(list)
	purgedUploads = len(staleUploads)
	summary = fmt.Sprintf(
		"清理过期投递 %d 条（释放 %.2f MB），清理超时分片 %d 个，解除过期锁定 %d 条",
		purgedItems, float64(freedBytes)/(1024*1024), purgedUploads, purgedLockouts,
	)
	return
}

// StartDropCleanupLoop runs periodic background expiry cleanup for Remote Delivery Box.
func (s *Server) StartDropCleanupLoop(ctx context.Context) {
	ticker := time.NewTicker(10 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			policy := s.getDropPolicy()
			if !policy.CleanupEnabled {
				continue
			}
			_, _, _, _, summary := s.runDropCleanup()
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(
					`UPDATE cron_jobs SET last_run_at = ?, last_status = 'ok', last_summary = ? WHERE id = 'drop_cleanup'`,
					nowISO(), summary,
				)
				return e
			})
		}
	}
}

// ============================================================
// SUMMARY & ADMIN OVERVIEW BUILDERS
// ============================================================

func (s *Server) buildDropSummary(actor dropActor) DropSummaryPayload {
	policy := s.getDropPolicy()
	allMounts := s.listDropMounts(true)
	stats := s.mountStatsMap()
	pubMounts := make([]DropMountInfo, 0, len(allMounts))
	for _, m := range allMounts {
		pubMounts = append(pubMounts, toPublicMount(m, stats))
	}
	var activeMount *DropMountInfo
	if len(pubMounts) > 0 {
		cp := pubMounts[0]
		activeMount = &cp
	}

	mountsByID := s.mountsByIDMap()
	items := make([]PublicDropItem, 0)
	var limits DropTierPolicy
	var usage dropUsageInfo
	var poolPtr *dropGlobalPool
	userDir := "/drop"

	if actor.IsGuest {
		limits = guestPolicyToTierLimits(policy.Guest)
		ipUsage, pool := s.getGuestDropUsage(actor.ClientIP)
		usage = ipUsage
		pool.MaxItems = policy.Guest.GlobalMaxItems
		pool.MaxBytes = int64(policy.Guest.GlobalMaxStorageMB) * 1024 * 1024
		poolPtr = &pool
		if len(allMounts) > 0 {
			vDir, _ := resolveGuestExclusiveDir(allMounts[0].MountPath, actor.GuestTokenHash)
			userDir = vDir
		}
		if rows, err := s.store.SQL.Query(
			`SELECT `+dropItemSelectCols+` FROM drop_items WHERE user_id = 0 AND guest_token_hash = ? ORDER BY id DESC LIMIT 50`,
			actor.GuestTokenHash,
		); err == nil {
			for rows.Next() {
				if it, err := scanDropItem(rows); err == nil {
					items = append(items, toPublicDropItem(it, mountsByID, true))
				}
			}
			_ = rows.Close()
		}
	} else {
		limits = s.tierLimitsForUser(actor.User, policy)
		usage = s.getUserDropUsage(actor.User.ID)
		if len(allMounts) > 0 {
			vDir, _ := resolveUserExclusiveDir(allMounts[0].MountPath, allMounts[0].UserDirTemplate, actor.User.ID, actor.User.Username)
			userDir = vDir
		}
		if rows, err := s.store.SQL.Query(
			`SELECT `+dropItemSelectCols+` FROM drop_items WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
			actor.User.ID,
		); err == nil {
			for rows.Next() {
				if it, err := scanDropItem(rows); err == nil {
					items = append(items, toPublicDropItem(it, mountsByID, true))
				}
			}
			_ = rows.Close()
		}
	}

	return DropSummaryPayload{
		Enabled:         policy.Enabled,
		IsGuest:         actor.IsGuest,
		GuestEnabled:    policy.Guest.Enabled,
		AllowFileUpload: !actor.IsGuest || policy.Guest.AllowFileUpload,
		GuestToken:      actor.RawGuestToken,
		ActiveMount:     activeMount,
		Mounts:          pubMounts,
		UserDir:         userDir,
		Limits:          limits,
		GlobalPool:      poolPtr,
		PolicyHints: dropPolicyHints{
			BlockedExtensions:      policy.BlockedExtensions,
			ChunkSizeKB:            policy.ChunkSizeKB,
			PasswordMaxAttempts:    policy.PasswordMaxAttempts,
			PasswordLockoutMinutes: policy.PasswordLockoutMinutes,
		},
		Usage: usage,
		Items: items,
	}
}

func (s *Server) buildDropAdminOverview() map[string]any {
	policy := s.getDropPolicy()
	allMounts := s.listDropMounts(false)
	stats := s.mountStatsMap()
	pubMounts := make([]DropMountInfo, 0, len(allMounts))
	activeMounts := 0
	mountsByID := make(map[int64]dropMountRecord, len(allMounts))
	for _, m := range allMounts {
		mountsByID[m.ID] = m
		if m.Enabled {
			activeMounts++
		}
		pubMounts = append(pubMounts, toPublicMount(m, stats))
	}

	now := nowISO()
	var totalItems, expiredItems, guestItems, activeLockouts int
	var totalBytes, guestBytes int64
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items`).Scan(&totalItems, &totalBytes)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_items WHERE expires_at IS NOT NULL AND expires_at <= ?`, now).Scan(&expiredItems)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM drop_items WHERE user_id = 0`).Scan(&guestItems, &guestBytes)
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_share_attempts WHERE locked_until IS NOT NULL AND locked_until > ?`, now).Scan(&activeLockouts)

	items := make([]PublicDropItem, 0)
	if rows, err := s.store.SQL.Query(`SELECT ` + dropItemSelectCols + ` FROM drop_items ORDER BY id DESC LIMIT 200`); err == nil {
		for rows.Next() {
			if it, err := scanDropItem(rows); err == nil {
				items = append(items, toPublicDropItem(it, mountsByID, false))
			}
		}
		_ = rows.Close()
	}

	var cronObj any
	var cID, cName, cSched, cStatus, cSummary string
	var cEnabled int
	var cLastRun sql.NullString
	if err := s.store.SQL.QueryRow(
		`SELECT id, name, schedule, enabled, last_run_at, last_status, last_summary FROM cron_jobs WHERE id = 'drop_cleanup'`,
	).Scan(&cID, &cName, &cSched, &cEnabled, &cLastRun, &cStatus, &cSummary); err == nil {
		var lr *string
		if cLastRun.Valid && cLastRun.String != "" {
			v := cLastRun.String
			lr = &v
		}
		cronObj = map[string]any{
			"id":           cID,
			"name":         cName,
			"schedule":     cSched,
			"enabled":      cEnabled,
			"last_run_at":  lr,
			"last_status":  cStatus,
			"last_summary": cSummary,
		}
	}

	return map[string]any{
		"policy": policy,
		"mounts": pubMounts,
		"cron":   cronObj,
		"stats": map[string]any{
			"total_items":     totalItems,
			"expired_items":   expiredItems,
			"total_bytes":     totalBytes,
			"guest_items":     guestItems,
			"guest_bytes":     guestBytes,
			"active_mounts":   activeMounts,
			"active_lockouts": activeLockouts,
			"checked_at":      now,
		},
		"items": items,
	}
}

// ============================================================
// USER & GUEST DELIVERY HANDLERS (/api/drop/*)
// ============================================================

func (s *Server) handleDropSummary(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	writeJSON(w, http.StatusOK, s.buildDropSummary(actor))
}

func (s *Server) handleDropCreateText(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	if actor.IsGuest {
		s.purgeExpiredGuestItems()
	}
	var req struct {
		Title          string `json:"title"`
		TextContent    string `json:"text_content"`
		HTMLContent    string `json:"html_content"`
		TextFormat     string `json:"text_format"`
		MountID        *int64 `json:"mount_id"`
		IsPublic       *bool  `json:"is_public"`
		AccessPassword string `json:"access_password"`
		ShareCode      string `json:"share_code"`
		ExpiresInHours *int   `json:"expires_in_hours"`
		BurnAfterRead  bool   `json:"burn_after_read"`
		MaxDownloads   int    `json:"max_downloads"`
	}
	if err := decodeJSON(r, &req, 4*1024*1024); err != nil {
		writeErr(w, http.StatusBadRequest, "请求内容格式无效或超出限制")
		return
	}
	textFormat := "plain"
	if req.TextFormat == "rich_html" && strings.TrimSpace(req.HTMLContent) != "" {
		textFormat = "rich_html"
	}
	sanHTML := ""
	if textFormat == "rich_html" {
		sanHTML = sanitizeRichHTML(req.HTMLContent)
	}
	plainText := req.TextContent
	if strings.TrimSpace(plainText) == "" && sanHTML == "" {
		writeErr(w, http.StatusBadRequest, "请输入或粘贴要投递的文字内容")
		return
	}
	sizeBytes := int64(len(plainText) + len(sanHTML))
	if sizeBytes <= 0 {
		sizeBytes = 1
	}

	policy := s.getDropPolicy()
	if ok, reason := s.checkActorQuota(actor, policy, "text", sizeBytes); !ok {
		writeErr(w, http.StatusForbidden, reason)
		return
	}
	mount, err := s.resolveActiveMount(req.MountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	isPublic := true
	if !actor.IsGuest && req.IsPublic != nil {
		isPublic = *req.IsPublic
		if isPublic && !s.tierLimitsForUser(actor.User, policy).AllowPublicShare {
			isPublic = false
		}
	}

	shareCode, err := s.allocateUniqueShareCode(req.ShareCode, actor.IsGuest)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	pickupCode := s.allocateUniquePickupCode()

	passHash := ""
	if pw := strings.TrimSpace(req.AccessPassword); pw != "" {
		if len(pw) > 64 {
			writeErr(w, http.StatusBadRequest, "访问密码长度不能超过 64 位")
			return
		}
		h, hErr := hashPassword(pw)
		if hErr != nil {
			writeErr(w, http.StatusInternalServerError, "密码加密失败")
			return
		}
		passHash = h
	}

	title := strings.TrimSpace(req.Title)
	if title == "" {
		preview := extractPlainPreview(plainText, sanHTML)
		runes := []rune(preview)
		if len(runes) > 36 {
			title = string(runes[:36]) + "…"
		} else if len(runes) > 0 {
			title = string(runes)
		} else {
			title = "文字投递"
		}
	}

	var userID int64
	username := "guest"
	vDir := ""
	if actor.IsGuest {
		vDir, _ = resolveGuestExclusiveDir(mount.MountPath, actor.GuestTokenHash)
	} else {
		userID = actor.User.ID
		username = actor.User.Username
		vDir, _ = resolveUserExclusiveDir(mount.MountPath, mount.UserDirTemplate, userID, username)
	}
	virtualPath := vDir + "/" + shareCode + ".txt"
	expiresAt := s.computeDropExpiry(actor, policy, req.ExpiresInHours)
	maxDl := clampIntRange(req.MaxDownloads, 0, 10000)
	burnInt := 0
	if req.BurnAfterRead {
		burnInt = 1
		maxDl = 1
	}
	isPubInt := 0
	if isPublic {
		isPubInt = 1
	}

	now := nowISO()
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO drop_items (
				user_id, username, guest_token_hash, client_ip, mount_id, share_code, pickup_code,
				kind, title, text_format, text_content, html_content, original_filename,
				stored_rel_path, virtual_path, mime_type, size_bytes, is_public, password_hash,
				burn_after_read, max_downloads, download_count, view_count, expires_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'text', ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
			userID, username, actor.GuestTokenHash, actor.ClientIP, mount.ID, shareCode, pickupCode,
			title, textFormat, plainText, sanHTML,
			virtualPath, "text/plain; charset=utf-8", sizeBytes, isPubInt, passHash,
			burnInt, maxDl, expiresAt, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		dayKey := utcDayKey()
		if actor.IsGuest {
			cleanIP := normalizeDropClientIP(actor.ClientIP)
			var cnt int
			_ = s.store.SQL.QueryRow(
				`SELECT COUNT(*) FROM drop_items WHERE user_id = 0 AND client_ip = ? AND substr(created_at, 1, 10) = ?`,
				cleanIP, dayKey,
			).Scan(&cnt)
			s.recordDailyDropUsageLocked("guest:"+cleanIP, dayKey, cnt)
		} else {
			var cnt int
			_ = s.store.SQL.QueryRow(
				`SELECT COUNT(*) FROM drop_items WHERE user_id = ? AND substr(created_at, 1, 10) = ?`,
				userID, dayKey,
			).Scan(&cnt)
			s.recordDailyDropUsageLocked(fmt.Sprintf("user:%d", userID), dayKey, cnt)
		}
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "创建文字投递失败")
		return
	}

	row := s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, newID)
	created, err := scanDropItem(row)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取投递记录失败")
		return
	}
	pubItem := toPublicDropItem(created, s.mountsByIDMap(), true)
	if !actor.IsGuest && actor.User != nil {
		s.writeAudit(&actor.User.ID, actor.User.Username, "drop.text_created", "drop_item",
			strconv.FormatInt(pubItem.ID, 10),
			fmt.Sprintf("远程文字投递「%s」", pubItem.Title), actor.ClientIP)
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item":    pubItem,
		"summary": s.buildDropSummary(actor),
	})
}

func (s *Server) persistDropFileRecord(
	actor dropActor,
	mount *dropMountRecord,
	policy DropGlobalPolicy,
	filename, mimeType, title string,
	data []byte,
	srcFilePath string,
	totalSize int64,
	isPublicReq bool,
	passHash string,
	requestedShareCode string,
	expiresInHours *int,
	burnAfterRead bool,
	maxDownloads int,
) (*PublicDropItem, int, error) {
	safeName := sanitizeDropFilename(filename)
	if strings.TrimSpace(mimeType) == "" {
		mimeType = "application/octet-stream"
	}
	if blocked, reason := isExecutableOrBlockedFile(safeName, mimeType, policy); blocked {
		return nil, http.StatusBadRequest, fmt.Errorf("%s", reason)
	}
	if ok, reason := s.checkActorQuota(actor, policy, "file", totalSize); !ok {
		return nil, http.StatusForbidden, fmt.Errorf("%s", reason)
	}
	shareCode, err := s.allocateUniqueShareCode(requestedShareCode, actor.IsGuest)
	if err != nil {
		return nil, http.StatusBadRequest, err
	}
	pickupCode := s.allocateUniquePickupCode()

	isPublic := true
	if !actor.IsGuest {
		isPublic = isPublicReq
		if isPublic && !s.tierLimitsForUser(actor.User, policy).AllowPublicShare {
			isPublic = false
		}
	}

	var userID int64
	username := "guest"
	var vDir, relSubdir string
	if actor.IsGuest {
		vDir, relSubdir = resolveGuestExclusiveDir(mount.MountPath, actor.GuestTokenHash)
	} else {
		userID = actor.User.ID
		username = actor.User.Username
		vDir, relSubdir = resolveUserExclusiveDir(mount.MountPath, mount.UserDirTemplate, userID, username)
	}

	storedName := fmt.Sprintf("%d_%s_%s", time.Now().UTC().UnixMilli(), randomHex(4), safeName)
	storedRel := filepath.ToSlash(filepath.Join(fmt.Sprintf("mount_%d", mount.ID), relSubdir, storedName))
	absTarget, err := safeJoinUnder(s.dropStorageRoot(), storedRel)
	if err != nil {
		return nil, http.StatusBadRequest, fmt.Errorf("无效的存储路径")
	}
	if err := os.MkdirAll(filepath.Dir(absTarget), 0o750); err != nil {
		return nil, http.StatusInternalServerError, fmt.Errorf("创建存储目录失败")
	}

	if srcFilePath != "" {
		if err := os.Rename(srcFilePath, absTarget); err != nil {
			// Cross-device fallback copy
			inF, oErr := os.Open(srcFilePath)
			if oErr != nil {
				return nil, http.StatusInternalServerError, fmt.Errorf("写入文件失败")
			}
			outF, cErr := os.OpenFile(absTarget, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
			if cErr != nil {
				_ = inF.Close()
				return nil, http.StatusInternalServerError, fmt.Errorf("写入文件失败")
			}
			_, cpErr := io.Copy(outF, inF)
			_ = inF.Close()
			_ = outF.Close()
			_ = os.Remove(srcFilePath)
			if cpErr != nil {
				_ = os.Remove(absTarget)
				return nil, http.StatusInternalServerError, fmt.Errorf("写入文件失败")
			}
		}
	} else {
		if err := os.WriteFile(absTarget, data, 0o640); err != nil {
			return nil, http.StatusInternalServerError, fmt.Errorf("写入文件失败")
		}
	}

	finalTitle := strings.TrimSpace(title)
	if finalTitle == "" {
		finalTitle = safeName
	}
	virtualPath := vDir + "/" + safeName
	expiresAt := s.computeDropExpiry(actor, policy, expiresInHours)
	maxDl := clampIntRange(maxDownloads, 0, 10000)
	burnInt := 0
	if burnAfterRead {
		burnInt = 1
		maxDl = 1
	}
	isPubInt := 0
	if isPublic {
		isPubInt = 1
	}

	now := nowISO()
	var newID int64
	err = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO drop_items (
				user_id, username, guest_token_hash, client_ip, mount_id, share_code, pickup_code,
				kind, title, text_format, text_content, html_content, original_filename,
				stored_rel_path, virtual_path, mime_type, size_bytes, is_public, password_hash,
				burn_after_read, max_downloads, download_count, view_count, expires_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 'file', ?, 'plain', '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
			userID, username, actor.GuestTokenHash, actor.ClientIP, mount.ID, shareCode, pickupCode,
			finalTitle, safeName, storedRel, virtualPath, mimeType, totalSize, isPubInt, passHash,
			burnInt, maxDl, expiresAt, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		dayKey := utcDayKey()
		if actor.IsGuest {
			cleanIP := normalizeDropClientIP(actor.ClientIP)
			var cnt int
			_ = s.store.SQL.QueryRow(
				`SELECT COUNT(*) FROM drop_items WHERE user_id = 0 AND client_ip = ? AND substr(created_at, 1, 10) = ?`,
				cleanIP, dayKey,
			).Scan(&cnt)
			s.recordDailyDropUsageLocked("guest:"+cleanIP, dayKey, cnt)
		} else {
			var cnt int
			_ = s.store.SQL.QueryRow(
				`SELECT COUNT(*) FROM drop_items WHERE user_id = ? AND substr(created_at, 1, 10) = ?`,
				userID, dayKey,
			).Scan(&cnt)
			s.recordDailyDropUsageLocked(fmt.Sprintf("user:%d", userID), dayKey, cnt)
		}
		return nil
	})
	if err != nil {
		_ = os.Remove(absTarget)
		return nil, http.StatusInternalServerError, fmt.Errorf("保存文件投递记录失败")
	}

	row := s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, newID)
	created, err := scanDropItem(row)
	if err != nil {
		return nil, http.StatusInternalServerError, fmt.Errorf("读取文件记录失败")
	}
	pub := toPublicDropItem(created, s.mountsByIDMap(), false)
	return &pub, http.StatusCreated, nil
}

func (s *Server) handleDropUploadFile(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	if actor.IsGuest {
		s.purgeExpiredGuestItems()
	}
	defer r.Body.Close()
	buf, err := io.ReadAll(http.MaxBytesReader(w, r.Body, dropMaxSingleUploadSize))
	if err != nil {
		writeErr(w, http.StatusRequestEntityTooLarge, "上传文件超过单次直传限制，请使用分片上传")
		return
	}
	if len(buf) == 0 {
		writeErr(w, http.StatusBadRequest, "文件内容为空")
		return
	}

	filename := safeDecodeHeaderVal(r.Header.Get("X-Drop-Filename"))
	if filename == "" {
		filename = "upload.bin"
	}
	mimeType := safeDecodeHeaderVal(r.Header.Get("X-Drop-Mime"))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	title := safeDecodeHeaderVal(r.Header.Get("X-Drop-Title"))
	var mountID *int64
	if rawMid, err := strconv.ParseInt(strings.TrimSpace(r.Header.Get("X-Drop-Mount-Id")), 10, 64); err == nil && rawMid > 0 {
		mountID = &rawMid
	}
	isPublic := strings.TrimSpace(r.Header.Get("X-Drop-Public")) != "false"
	accessPassword := safeDecodeHeaderVal(r.Header.Get("X-Drop-Password"))
	shareCode := safeDecodeHeaderVal(r.Header.Get("X-Drop-Share-Code"))
	var expiresHours *int
	if eh, err := strconv.Atoi(strings.TrimSpace(r.Header.Get("X-Drop-Expires-Hours"))); err == nil && eh >= 0 {
		expiresHours = &eh
	}
	maxDl, _ := strconv.Atoi(strings.TrimSpace(r.Header.Get("X-Drop-Max-Downloads")))
	burn := strings.TrimSpace(r.Header.Get("X-Drop-Burn")) == "true"

	passHash := ""
	if pw := strings.TrimSpace(accessPassword); pw != "" {
		h, hErr := hashPassword(pw)
		if hErr != nil {
			writeErr(w, http.StatusInternalServerError, "密码加密失败")
			return
		}
		passHash = h
	}

	policy := s.getDropPolicy()
	mount, err := s.resolveActiveMount(mountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	pubItem, status, err := s.persistDropFileRecord(
		actor, mount, policy, filename, mimeType, title,
		buf, "", int64(len(buf)), isPublic, passHash, shareCode, expiresHours, burn, maxDl,
	)
	if err != nil {
		writeErr(w, status, err.Error())
		return
	}

	if !actor.IsGuest && actor.User != nil {
		s.writeAudit(&actor.User.ID, actor.User.Username, "drop.file_uploaded", "drop_item",
			strconv.FormatInt(pubItem.ID, 10),
			fmt.Sprintf("上传文件「%s」至 %s", pubItem.OriginalFilename, pubItem.VirtualPath), actor.ClientIP)
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item":    pubItem,
		"summary": s.buildDropSummary(actor),
	})
}

// ============================================================
// CHUNKED UPLOAD HANDLERS (/api/drop/uploads/*)
// ============================================================

func (s *Server) getUploadSession(uploadID string) (*dropUploadSession, error) {
	if !dropHexIDRe.MatchString(uploadID) {
		return nil, fmt.Errorf("无效的上传会话 ID")
	}
	var sess dropUploadSession
	var isPub, burn int
	var uploadedJSON string
	var expHours sql.NullInt64
	err := s.store.SQL.QueryRow(
		`SELECT upload_id, user_id, username, guest_token_hash, client_ip, mount_id, filename, mime_type,
		        total_size, chunk_size, total_chunks, uploaded_chunks_json, title, is_public,
		        password_hash, share_code, expires_in_hours, burn_after_read, max_downloads, created_at, expires_at
		 FROM drop_upload_sessions WHERE upload_id = ?`, uploadID,
	).Scan(
		&sess.UploadID, &sess.UserID, &sess.Username, &sess.GuestTokenHash, &sess.ClientIP,
		&sess.MountID, &sess.Filename, &sess.MimeType, &sess.TotalSize, &sess.ChunkSize, &sess.TotalChunks,
		&uploadedJSON, &sess.Title, &isPub, &sess.PasswordHash, &sess.ShareCode, &expHours,
		&burn, &sess.MaxDownloads, &sess.CreatedAt, &sess.ExpiresAt,
	)
	if err != nil {
		return nil, fmt.Errorf("上传会话不存在或已过期")
	}
	sess.IsPublic = isPub != 0
	sess.BurnAfterRead = burn != 0
	if expHours.Valid {
		v := int(expHours.Int64)
		sess.ExpiresInHours = &v
	}
	_ = json.Unmarshal([]byte(uploadedJSON), &sess.UploadedChunks)
	if sess.UploadedChunks == nil {
		sess.UploadedChunks = []int{}
	}
	return &sess, nil
}

func (s *Server) handleDropUploadInit(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	if actor.IsGuest {
		s.purgeExpiredGuestItems()
	}
	var req struct {
		Filename       string `json:"filename"`
		MimeType       string `json:"mime_type"`
		TotalSize      int64  `json:"total_size"`
		Title          string `json:"title"`
		MountID        *int64 `json:"mount_id"`
		IsPublic       *bool  `json:"is_public"`
		AccessPassword string `json:"access_password"`
		ShareCode      string `json:"share_code"`
		ExpiresInHours *int   `json:"expires_in_hours"`
		BurnAfterRead  bool   `json:"burn_after_read"`
		MaxDownloads   int    `json:"max_downloads"`
	}
	if err := decodeJSON(r, &req, 32768); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的分片初始化参数")
		return
	}
	if req.TotalSize <= 0 {
		writeErr(w, http.StatusBadRequest, "文件大小必须大于 0")
		return
	}
	safeName := sanitizeDropFilename(req.Filename)
	mimeType := strings.TrimSpace(req.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	policy := s.getDropPolicy()
	if blocked, reason := isExecutableOrBlockedFile(safeName, mimeType, policy); blocked {
		writeErr(w, http.StatusBadRequest, reason)
		return
	}
	if ok, reason := s.checkActorQuota(actor, policy, "file", req.TotalSize); !ok {
		writeErr(w, http.StatusForbidden, reason)
		return
	}
	mount, err := s.resolveActiveMount(req.MountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	chunkSize := policy.ChunkSizeKB * 1024
	if chunkSize < 256*1024 {
		chunkSize = 1024 * 1024
	}
	totalChunks := int(math.Ceil(float64(req.TotalSize) / float64(chunkSize)))
	if totalChunks < 1 {
		totalChunks = 1
	}
	if totalChunks > 4096 {
		writeErr(w, http.StatusBadRequest, "文件分片数量超出上限")
		return
	}

	passHash := ""
	if pw := strings.TrimSpace(req.AccessPassword); pw != "" {
		h, hErr := hashPassword(pw)
		if hErr != nil {
			writeErr(w, http.StatusInternalServerError, "密码加密失败")
			return
		}
		passHash = h
	}

	uploadID := randomHex(16)
	now := nowISO()
	expAt := time.Now().UTC().Add(2 * time.Hour).Format(time.RFC3339)

	var userID int64
	username := "guest"
	vDir := ""
	if actor.IsGuest {
		vDir, _ = resolveGuestExclusiveDir(mount.MountPath, actor.GuestTokenHash)
	} else {
		userID = actor.User.ID
		username = actor.User.Username
		vDir, _ = resolveUserExclusiveDir(mount.MountPath, mount.UserDirTemplate, userID, username)
	}
	isPubInt := 1
	if !actor.IsGuest && req.IsPublic != nil && !*req.IsPublic {
		isPubInt = 0
	}
	burnInt := 0
	if req.BurnAfterRead {
		burnInt = 1
	}
	shareCode := ""
	if !actor.IsGuest {
		shareCode = strings.TrimSpace(req.ShareCode)
	}

	err = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`INSERT INTO drop_upload_sessions (
				upload_id, user_id, username, guest_token_hash, client_ip, mount_id,
				filename, mime_type, total_size, chunk_size, total_chunks, uploaded_chunks_json,
				title, is_public, password_hash, share_code, expires_in_hours, burn_after_read,
				max_downloads, created_at, expires_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			uploadID, userID, username, actor.GuestTokenHash, actor.ClientIP, mount.ID,
			safeName, mimeType, req.TotalSize, chunkSize, totalChunks,
			strings.TrimSpace(req.Title), isPubInt, passHash, shareCode, req.ExpiresInHours,
			burnInt, clampIntRange(req.MaxDownloads, 0, 10000), now, expAt,
		)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "创建分片上传会话失败")
		return
	}

	writeJSON(w, http.StatusCreated, DropUploadInitResponse{
		UploadID:          uploadID,
		ChunkSize:         chunkSize,
		TotalChunks:       totalChunks,
		UploadedChunks:    []int{},
		DirectMode:        "local_chunked",
		MountName:         mount.Name,
		TargetVirtualPath: vDir + "/" + safeName,
		ExpiresAt:         expAt,
	})
}

func (s *Server) handleDropUploadStatus(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	uploadID := strings.TrimSpace(r.PathValue("uploadId"))
	sess, err := s.getUploadSession(uploadID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	if !actor.ownsUpload(sess) {
		writeErr(w, http.StatusForbidden, "无权访问该上传会话")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"upload_id":       sess.UploadID,
		"chunk_size":      sess.ChunkSize,
		"total_chunks":    sess.TotalChunks,
		"uploaded_chunks": sess.UploadedChunks,
		"total_size":      sess.TotalSize,
		"expires_at":      sess.ExpiresAt,
	})
}

func (s *Server) handleDropUploadChunk(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	uploadID := strings.TrimSpace(r.PathValue("uploadId"))
	idx, err := strconv.Atoi(strings.TrimSpace(r.PathValue("index")))
	if err != nil || idx < 0 {
		writeErr(w, http.StatusBadRequest, "无效的分片序号")
		return
	}
	sess, err := s.getUploadSession(uploadID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	if !actor.ownsUpload(sess) {
		writeErr(w, http.StatusForbidden, "无权写入该上传会话")
		return
	}
	if idx >= sess.TotalChunks {
		writeErr(w, http.StatusBadRequest, "分片序号超出范围")
		return
	}
	defer r.Body.Close()
	buf, err := io.ReadAll(http.MaxBytesReader(w, r.Body, dropMaxChunkSize))
	if err != nil {
		writeErr(w, http.StatusRequestEntityTooLarge, "单个分片大小超出限制")
		return
	}
	chunkDir, err := safeJoinUnder(s.dropStorageRoot(), "_chunks", sess.UploadID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "无效的分片路径")
		return
	}
	if err := os.MkdirAll(chunkDir, 0o750); err != nil {
		writeErr(w, http.StatusInternalServerError, "创建分片暂存目录失败")
		return
	}
	chunkFile, err := safeJoinUnder(chunkDir, fmt.Sprintf("chunk_%05d.part", idx))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "无效的分片文件名")
		return
	}
	if err := os.WriteFile(chunkFile, buf, 0o640); err != nil {
		writeErr(w, http.StatusInternalServerError, "写入分片文件失败")
		return
	}

	found := false
	for _, existing := range sess.UploadedChunks {
		if existing == idx {
			found = true
			break
		}
	}
	if !found {
		sess.UploadedChunks = append(sess.UploadedChunks, idx)
		sort.Ints(sess.UploadedChunks)
		b, _ := json.Marshal(sess.UploadedChunks)
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(
				`UPDATE drop_upload_sessions SET uploaded_chunks_json = ? WHERE upload_id = ?`,
				string(b), sess.UploadID,
			)
			return e
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"upload_id":       sess.UploadID,
		"chunk_index":     idx,
		"uploaded_chunks": sess.UploadedChunks,
		"total_chunks":    sess.TotalChunks,
		"complete_ready":  len(sess.UploadedChunks) >= sess.TotalChunks,
	})
}

func (s *Server) handleDropUploadComplete(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	uploadID := strings.TrimSpace(r.PathValue("uploadId"))
	sess, err := s.getUploadSession(uploadID)
	if err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	if !actor.ownsUpload(sess) {
		writeErr(w, http.StatusForbidden, "无权合并该上传会话")
		return
	}
	if len(sess.UploadedChunks) < sess.TotalChunks {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("分片尚未上传完整（%d/%d）", len(sess.UploadedChunks), sess.TotalChunks))
		return
	}
	mount, err := s.resolveActiveMount(&sess.MountID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	chunkDir, err := safeJoinUnder(s.dropStorageRoot(), "_chunks", sess.UploadID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "无效的分片路径")
		return
	}
	mergedPath, err := safeJoinUnder(chunkDir, "merged.tmp")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "无效的合并路径")
		return
	}
	outF, err := os.OpenFile(mergedPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "创建合并临时文件失败")
		return
	}
	var actualSize int64
	for i := 0; i < sess.TotalChunks; i++ {
		cPath, pErr := safeJoinUnder(chunkDir, fmt.Sprintf("chunk_%05d.part", i))
		if pErr != nil {
			_ = outF.Close()
			writeErr(w, http.StatusBadRequest, "分片路径异常")
			return
		}
		inF, oErr := os.Open(cPath)
		if oErr != nil {
			_ = outF.Close()
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("缺少第 %d 个分片文件", i+1))
			return
		}
		n, cpErr := io.Copy(outF, inF)
		_ = inF.Close()
		if cpErr != nil {
			_ = outF.Close()
			writeErr(w, http.StatusInternalServerError, "合并分片失败")
			return
		}
		actualSize += n
	}
	_ = outF.Close()

	policy := s.getDropPolicy()
	pubItem, status, err := s.persistDropFileRecord(
		actor, mount, policy, sess.Filename, sess.MimeType, sess.Title,
		nil, mergedPath, actualSize, sess.IsPublic, sess.PasswordHash, sess.ShareCode,
		sess.ExpiresInHours, sess.BurnAfterRead, sess.MaxDownloads,
	)
	if err != nil {
		s.removeUploadChunksDir(sess.UploadID)
		writeErr(w, status, err.Error())
		return
	}

	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM drop_upload_sessions WHERE upload_id = ?`, sess.UploadID)
		return e
	})
	s.removeUploadChunksDir(sess.UploadID)

	if !actor.IsGuest && actor.User != nil {
		s.writeAudit(&actor.User.ID, actor.User.Username, "drop.file_uploaded_chunked", "drop_item",
			strconv.FormatInt(pubItem.ID, 10),
			fmt.Sprintf("分片上传完成「%s」至 %s", pubItem.OriginalFilename, pubItem.VirtualPath), actor.ClientIP)
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"item":    pubItem,
		"summary": s.buildDropSummary(actor),
	})
}

func (s *Server) handleDropUploadCancel(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	uploadID := strings.TrimSpace(r.PathValue("uploadId"))
	if sess, err := s.getUploadSession(uploadID); err == nil {
		if !actor.ownsUpload(sess) {
			writeErr(w, http.StatusForbidden, "无权取消该上传会话")
			return
		}
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`DELETE FROM drop_upload_sessions WHERE upload_id = ?`, sess.UploadID)
			return e
		})
		s.removeUploadChunksDir(sess.UploadID)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ============================================================
// ITEM UPDATE, DELETE, OWNER DOWNLOAD
// ============================================================

func (s *Server) handleDropUpdateItem(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的条目 ID")
		return
	}
	row := s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, id)
	item, err := scanDropItem(row)
	if err != nil {
		writeErr(w, http.StatusNotFound, "投递条目不存在")
		return
	}
	if !actor.ownsItem(item) {
		writeErr(w, http.StatusForbidden, "无权修改该投递条目")
		return
	}

	var req struct {
		Title          *string `json:"title"`
		IsPublic       *bool   `json:"is_public"`
		AccessPassword *string `json:"access_password"`
		ClearPassword  bool    `json:"clear_password"`
		ExpiresInHours *int    `json:"expires_in_hours"`
		BurnAfterRead  *bool   `json:"burn_after_read"`
		MaxDownloads   *int    `json:"max_downloads"`
	}
	if err := decodeJSON(r, &req, 16384); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的更新参数")
		return
	}

	policy := s.getDropPolicy()
	title := item.Title
	if req.Title != nil && strings.TrimSpace(*req.Title) != "" {
		title = strings.TrimSpace(*req.Title)
	}
	isPublic := item.IsPublic
	if !actor.IsGuest && req.IsPublic != nil {
		isPublic = *req.IsPublic
	}
	passHash := item.PasswordHash
	if req.ClearPassword {
		passHash = ""
	} else if req.AccessPassword != nil && strings.TrimSpace(*req.AccessPassword) != "" {
		h, hErr := hashPassword(strings.TrimSpace(*req.AccessPassword))
		if hErr != nil {
			writeErr(w, http.StatusInternalServerError, "密码加密失败")
			return
		}
		passHash = h
	}
	expiresAt := item.ExpiresAt
	if req.ExpiresInHours != nil {
		expiresAt = s.computeDropExpiry(actor, policy, req.ExpiresInHours)
	}
	burn := item.BurnAfterRead
	maxDl := item.MaxDownloads
	if req.MaxDownloads != nil {
		maxDl = clampIntRange(*req.MaxDownloads, 0, 10000)
	}
	if req.BurnAfterRead != nil {
		burn = *req.BurnAfterRead
		if burn {
			maxDl = 1
		}
	}

	isPubInt, burnInt := 0, 0
	if isPublic {
		isPubInt = 1
	}
	if burn {
		burnInt = 1
	}
	now := nowISO()
	err = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE drop_items SET title = ?, is_public = ?, password_hash = ?, expires_at = ?, burn_after_read = ?, max_downloads = ?, updated_at = ? WHERE id = ?`,
			title, isPubInt, passHash, expiresAt, burnInt, maxDl, now, item.ID,
		)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "更新失败")
		return
	}

	updated, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, item.ID))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取更新后的条目失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"item":    toPublicDropItem(updated, s.mountsByIDMap(), true),
		"summary": s.buildDropSummary(actor),
	})
}

func (s *Server) handleDropDeleteItem(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的条目 ID")
		return
	}
	row := s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, id)
	item, err := scanDropItem(row)
	if err != nil {
		writeErr(w, http.StatusNotFound, "投递条目不存在")
		return
	}
	if !actor.ownsItem(item) {
		writeErr(w, http.StatusForbidden, "无权删除该投递条目")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, item.ID)
		return e
	})
	s.removeDropPhysicalFile(item.StoredRelPath)
	if !actor.IsGuest && actor.User != nil {
		s.writeAudit(&actor.User.ID, actor.User.Username, "drop.item_deleted", "drop_item",
			strconv.FormatInt(item.ID, 10),
			fmt.Sprintf("删除投递条目「%s」(%s)", item.Title, item.VirtualPath), actor.ClientIP)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"summary": s.buildDropSummary(actor),
	})
}

func (s *Server) handleDropOwnerDownload(w http.ResponseWriter, r *http.Request) {
	actor := s.resolveDropActor(w, r)
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的条目 ID")
		return
	}
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, id))
	if err != nil {
		writeErr(w, http.StatusNotFound, "投递条目不存在")
		return
	}
	if !actor.ownsItem(item) {
		writeErr(w, http.StatusForbidden, "无权下载该条目")
		return
	}
	if item.Kind == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(item.ShareCode+".txt")))
		_, _ = w.Write([]byte(item.TextContent))
		return
	}
	absPath, err := safeJoinUnder(s.dropStorageRoot(), item.StoredRelPath)
	if err != nil {
		writeErr(w, http.StatusNotFound, "文件不存在")
		return
	}
	if _, stErr := os.Stat(absPath); stErr != nil {
		writeErr(w, http.StatusNotFound, "底层存储文件已被清理")
		return
	}
	safeMime := strings.TrimSpace(item.MimeType)
	if safeMime == "" {
		safeMime = "application/octet-stream"
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", safeMime)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(item.OriginalFilename)))
	http.ServeFile(w, r, absPath)
}

// ============================================================
// PUBLIC PICKUP & SHARE HANDLERS (/api/drop/pickup/*, /api/drop/share/*)
// ============================================================

func (s *Server) handleDropPickup(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if allowed, retrySec := s.checkResetRateLimit("pickup:ip:"+ip, 30, 15*60*1000, true); !allowed {
		w.Header().Set("Retry-After", fmt.Sprintf("%d", retrySec))
		writeJSON(w, http.StatusTooManyRequests, map[string]any{
			"error":               fmt.Sprintf("取件码查询过于频繁，请 %d 秒后再试", retrySec),
			"retry_after_seconds": retrySec,
		})
		return
	}
	authCtx := s.authenticate(r)
	clean := normalizePickupCode(r.PathValue("pickupCode"))
	if len(clean) != 6 {
		writeErr(w, http.StatusBadRequest, "请输入 6 位数字取件码")
		return
	}
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE pickup_code = ?`, clean))
	if err != nil {
		writeErr(w, http.StatusNotFound, "取件码不存在或内容已销毁")
		return
	}
	if isDropExpired(item.ExpiresAt) {
		writeErr(w, http.StatusGone, "该取件码对应的投递内容已过期")
		return
	}
	if item.MaxDownloads > 0 && item.DownloadCount >= item.MaxDownloads {
		writeErr(w, http.StatusGone, "该投递已达到提取上限或已阅后即焚")
		return
	}
	isOwnerOrAdmin := authCtx.User != nil && (authCtx.User.ID == item.UserID || authCtx.User.Role == "owner" || authCtx.User.Role == "admin")
	if !item.IsPublic && !isOwnerOrAdmin {
		writeErr(w, http.StatusForbidden, "该投递为私有内容，需由投递者本人访问")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"share_code":      item.ShareCode,
		"pickup_code":     item.PickupCode,
		"kind":            item.Kind,
		"title":           item.Title,
		"has_password":    strings.TrimSpace(item.PasswordHash) != "",
		"burn_after_read": item.BurnAfterRead,
	})
}

func (s *Server) buildShareLookup(item *dropItemRecord, unlocked bool, token string, requiresBurnConfirm, burned bool) DropShareLookup {
	out := DropShareLookup{
		Code:                item.ShareCode,
		PickupCode:          item.PickupCode,
		Kind:                item.Kind,
		Title:               item.Title,
		OwnerUsername:       item.Username,
		OriginalFilename:    item.OriginalFilename,
		MimeType:            item.MimeType,
		SizeBytes:           item.SizeBytes,
		HasPassword:         strings.TrimSpace(item.PasswordHash) != "",
		BurnAfterRead:       item.BurnAfterRead,
		RequiresBurnConfirm: requiresBurnConfirm,
		Burned:              burned,
		Unlocked:            unlocked,
		DownloadCount:       item.DownloadCount,
		MaxDownloads:        item.MaxDownloads,
		ViewCount:           item.ViewCount,
		ExpiresAt:           item.ExpiresAt,
		CreatedAt:           item.CreatedAt,
		AccessToken:         token,
	}
	if unlocked && item.Kind == "text" {
		out.TextFormat = item.TextFormat
		out.TextContent = item.TextContent
		out.HTMLContent = item.HTMLContent
	}
	return out
}

func (s *Server) checkShareAccessible(item *dropItemRecord, viewer *UserRecord, policy DropGlobalPolicy) (int, string) {
	if isDropExpired(item.ExpiresAt) {
		return http.StatusGone, "该分享链接已过期并失效"
	}
	if item.MaxDownloads > 0 && item.DownloadCount >= item.MaxDownloads {
		return http.StatusGone, "该分享已达到最大提取次数或已阅后即焚"
	}
	isOwnerOrAdmin := viewer != nil && (viewer.ID == item.UserID || viewer.Role == "owner" || viewer.Role == "admin")
	if !item.IsPublic && !isOwnerOrAdmin {
		return http.StatusForbidden, "该投递未开启公开分享"
	}
	if !policy.AllowAnonymousShareView && viewer == nil {
		return http.StatusUnauthorized, "站点要求登录后才可查看分享内容"
	}
	return 0, ""
}

func (s *Server) handleDropShareGet(w http.ResponseWriter, r *http.Request) {
	authCtx := s.authenticate(r)
	code := strings.TrimSpace(r.PathValue("code"))
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE share_code = ?`, code))
	if err != nil {
		writeErr(w, http.StatusNotFound, "分享链接不存在或已被销毁")
		return
	}
	policy := s.getDropPolicy()
	if status, msg := s.checkShareAccessible(item, authCtx.User, policy); status != 0 {
		writeErr(w, status, msg)
		return
	}

	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`UPDATE drop_items SET view_count = view_count + 1 WHERE id = ?`, item.ID)
		return e
	})
	item.ViewCount++

	token := strings.TrimSpace(r.URL.Query().Get("token"))
	if token == "" {
		token = strings.TrimSpace(r.Header.Get("X-Drop-Share-Token"))
	}
	hasPass := strings.TrimSpace(item.PasswordHash) != ""
	isOwnerOrAdmin := authCtx.User != nil && (authCtx.User.ID == item.UserID || authCtx.User.Role == "owner" || authCtx.User.Role == "admin")
	unlocked := !hasPass || isOwnerOrAdmin || s.verifyShareAccessToken(item.ShareCode, token)

	if item.BurnAfterRead && item.Kind == "text" && !hasPass && !isOwnerOrAdmin {
		writeJSON(w, http.StatusOK, map[string]any{
			"share": s.buildShareLookup(item, false, "", true, false),
		})
		return
	}
	issuedToken := ""
	if unlocked && hasPass {
		issuedToken = s.signShareAccessToken(item.ShareCode)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"share": s.buildShareLookup(item, unlocked, issuedToken, false, false),
	})
}

func (s *Server) handleDropShareReveal(w http.ResponseWriter, r *http.Request) {
	authCtx := s.authenticate(r)
	code := strings.TrimSpace(r.PathValue("code"))
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE share_code = ?`, code))
	if err != nil {
		writeErr(w, http.StatusNotFound, "分享链接不存在或已被销毁")
		return
	}
	policy := s.getDropPolicy()
	if status, msg := s.checkShareAccessible(item, authCtx.User, policy); status != 0 {
		writeErr(w, status, msg)
		return
	}
	if strings.TrimSpace(item.PasswordHash) != "" {
		writeErr(w, http.StatusForbidden, "该阅后即焚内容设有访问密码，请先输入密码解锁")
		return
	}

	var deletedRows int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, item.ID)
		if e == nil {
			deletedRows, _ = res.RowsAffected()
		}
		return e
	})
	if deletedRows == 0 {
		writeErr(w, http.StatusGone, "该阅后即焚内容已被他人抢先查看并销毁")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"share": s.buildShareLookup(item, true, "", false, true),
	})
}

func (s *Server) handleDropShareVerify(w http.ResponseWriter, r *http.Request) {
	authCtx := s.authenticate(r)
	code := strings.TrimSpace(r.PathValue("code"))
	var req struct {
		Password string `json:"password"`
	}
	if err := decodeJSON(r, &req, 4096); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的请求体")
		return
	}
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE share_code = ?`, code))
	if err != nil {
		writeErr(w, http.StatusNotFound, "分享链接不存在或已被销毁")
		return
	}
	policy := s.getDropPolicy()
	if status, msg := s.checkShareAccessible(item, authCtx.User, policy); status != 0 {
		writeErr(w, status, msg)
		return
	}

	ip := clientIP(r)
	now := nowISO()
	var failedCount int
	var lockedUntil sql.NullString
	_ = s.store.SQL.QueryRow(
		`SELECT failed_count, locked_until FROM drop_share_attempts WHERE share_code = ? AND client_ip = ?`,
		item.ShareCode, ip,
	).Scan(&failedCount, &lockedUntil)
	if lockedUntil.Valid && lockedUntil.String > now {
		writeErr(w, http.StatusTooManyRequests, fmt.Sprintf("密码错误次数过多，已暂时锁定（%d 分钟后重试）", policy.PasswordLockoutMinutes))
		return
	}

	if strings.TrimSpace(item.PasswordHash) != "" && !verifyPassword(strings.TrimSpace(req.Password), item.PasswordHash) {
		nextFailed := failedCount + 1
		var nextLock any
		if nextFailed >= policy.PasswordMaxAttempts {
			nextLock = time.Now().UTC().Add(time.Duration(policy.PasswordLockoutMinutes) * time.Minute).Format(time.RFC3339)
		}
		_ = s.store.WithWriteLock(func() error {
			if s.store.Driver == "mysql" {
				_, e := s.store.SQL.Exec(
					`INSERT INTO drop_share_attempts (share_code, client_ip, failed_count, locked_until, last_attempt_at)
					 VALUES (?, ?, ?, ?, ?)
					 ON DUPLICATE KEY UPDATE failed_count = VALUES(failed_count), locked_until = VALUES(locked_until), last_attempt_at = VALUES(last_attempt_at)`,
					item.ShareCode, ip, nextFailed, nextLock, now,
				)
				return e
			}
			_, e := s.store.SQL.Exec(
				`INSERT INTO drop_share_attempts (share_code, client_ip, failed_count, locked_until, last_attempt_at)
				 VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(share_code, client_ip) DO UPDATE SET failed_count = excluded.failed_count, locked_until = excluded.locked_until, last_attempt_at = excluded.last_attempt_at`,
				item.ShareCode, ip, nextFailed, nextLock, now,
			)
			return e
		})
		rem := policy.PasswordMaxAttempts - nextFailed
		if rem <= 0 {
			writeErr(w, http.StatusTooManyRequests, fmt.Sprintf("访问密码连续错误，已锁定 %d 分钟", policy.PasswordLockoutMinutes))
			return
		}
		writeErr(w, http.StatusUnauthorized, fmt.Sprintf("访问密码不正确，还可重试 %d 次", rem))
		return
	}

	// Password verified — clear attempt record
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM drop_share_attempts WHERE share_code = ? AND client_ip = ?`, item.ShareCode, ip)
		return e
	})

	isOwnerOrAdmin := authCtx.User != nil && (authCtx.User.ID == item.UserID || authCtx.User.Role == "owner" || authCtx.User.Role == "admin")
	if item.BurnAfterRead && item.Kind == "text" && !isOwnerOrAdmin {
		var deletedRows int64
		_ = s.store.WithWriteLock(func() error {
			res, e := s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, item.ID)
			if e == nil {
				deletedRows, _ = res.RowsAffected()
			}
			return e
		})
		if deletedRows == 0 {
			writeErr(w, http.StatusGone, "该阅后即焚内容已被他人查看并销毁")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"share": s.buildShareLookup(item, true, "", false, true),
		})
		return
	}

	token := s.signShareAccessToken(item.ShareCode)
	writeJSON(w, http.StatusOK, map[string]any{
		"share": s.buildShareLookup(item, true, token, false, false),
	})
}

func (s *Server) handleDropShareDownload(w http.ResponseWriter, r *http.Request) {
	authCtx := s.authenticate(r)
	code := strings.TrimSpace(r.PathValue("code"))
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE share_code = ?`, code))
	if err != nil {
		writeErr(w, http.StatusNotFound, "分享链接不存在或已被销毁")
		return
	}
	policy := s.getDropPolicy()
	if status, msg := s.checkShareAccessible(item, authCtx.User, policy); status != 0 {
		writeErr(w, status, msg)
		return
	}
	token := strings.TrimSpace(r.URL.Query().Get("token"))
	hasPass := strings.TrimSpace(item.PasswordHash) != ""
	isOwnerOrAdmin := authCtx.User != nil && (authCtx.User.ID == item.UserID || authCtx.User.Role == "owner" || authCtx.User.Role == "admin")
	if hasPass && !isOwnerOrAdmin && !s.verifyShareAccessToken(item.ShareCode, token) {
		writeErr(w, http.StatusUnauthorized, "请先输入访问密码解锁后再下载")
		return
	}

	burned := false
	if item.BurnAfterRead && !isOwnerOrAdmin {
		var deletedRows int64
		_ = s.store.WithWriteLock(func() error {
			res, e := s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, item.ID)
			if e == nil {
				deletedRows, _ = res.RowsAffected()
			}
			return e
		})
		if deletedRows == 0 {
			writeErr(w, http.StatusGone, "该阅后即焚文件已被提取并销毁")
			return
		}
		burned = true
	} else {
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE drop_items SET download_count = download_count + 1 WHERE id = ?`, item.ID)
			return e
		})
	}

	if burned {
		w.Header().Set("X-Drop-Burned", "1")
	}
	if item.Kind == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename*=UTF-8''%s", url.PathEscape(item.ShareCode+".txt")))
		_, _ = w.Write([]byte(item.TextContent))
		return
	}

	absPath, err := safeJoinUnder(s.dropStorageRoot(), item.StoredRelPath)
	if err != nil {
		writeErr(w, http.StatusNotFound, "文件不存在")
		return
	}
	if _, stErr := os.Stat(absPath); stErr != nil {
		writeErr(w, http.StatusNotFound, "底层存储文件已被清理")
		return
	}
	safeMime := strings.TrimSpace(item.MimeType)
	if safeMime == "" {
		safeMime = "application/octet-stream"
	}
	disp := "attachment"
	lowMime := strings.ToLower(safeMime)
	if r.URL.Query().Get("inline") == "1" && strings.HasPrefix(lowMime, "image/") && !strings.Contains(lowMime, "svg") {
		disp = "inline"
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Content-Type", safeMime)
	w.Header().Set("Content-Disposition", fmt.Sprintf("%s; filename*=UTF-8''%s", disp, url.PathEscape(item.OriginalFilename)))
	http.ServeFile(w, r, absPath)
	if burned {
		_ = os.Remove(absPath)
	}
}

// ============================================================
// ADMIN HANDLERS (/api/admin/drop/*)
// ============================================================

func (s *Server) handleAdminDropOverview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	writeJSON(w, http.StatusOK, s.buildDropAdminOverview())
}

func (s *Server) handleAdminDropCreateMount(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var req struct {
		Name            string `json:"name"`
		Driver          string `json:"driver"`
		MountPath       string `json:"mount_path"`
		Endpoint        string `json:"endpoint"`
		Bucket          string `json:"bucket"`
		Region          string `json:"region"`
		AccessKey       string `json:"access_key"`
		SecretKey       string `json:"secret_key"`
		UserDirTemplate string `json:"user_dir_template"`
		IsDefault       bool   `json:"is_default"`
		Enabled         *bool  `json:"enabled"`
		MaxStorageMB    int    `json:"max_storage_mb"`
		Note            string `json:"note"`
	}
	if err := decodeJSON(r, &req, 32768); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的挂载点参数")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "请填写挂载点名称")
		return
	}
	driver := strings.ToLower(strings.TrimSpace(req.Driver))
	if driver != "local" && driver != "s3" && driver != "webdav" {
		driver = "local"
	}
	mPath := normalizeMountPath(req.MountPath)
	tpl := strings.TrimSpace(req.UserDirTemplate)
	if tpl == "" {
		tpl = "{username}"
	}
	enabledInt := 1
	if req.Enabled != nil && !*req.Enabled {
		enabledInt = 0
	}
	isDefInt := 0
	if req.IsDefault {
		isDefInt = 1
	}
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		if req.IsDefault {
			_, _ = s.store.SQL.Exec(`UPDATE drop_mounts SET is_default = 0`)
		}
		res, e := s.store.SQL.Exec(
			`INSERT INTO drop_mounts (name, driver, mount_path, endpoint, bucket, region, access_key, secret_key, user_dir_template, is_default, enabled, max_storage_mb, note, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			name, driver, mPath, strings.TrimSpace(req.Endpoint), strings.TrimSpace(req.Bucket),
			strings.TrimSpace(req.Region), strings.TrimSpace(req.AccessKey), strings.TrimSpace(req.SecretKey),
			tpl, isDefInt, enabledInt, clampIntRange(req.MaxStorageMB, 0, 1024*1024), strings.TrimSpace(req.Note),
			now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		writeErr(w, http.StatusConflict, "挂载路径已存在或保存失败")
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.mount_created", "drop_mount",
		strconv.FormatInt(newID, 10), fmt.Sprintf("新增远程投递挂载点「%s」(%s -> %s)", name, driver, mPath), clientIP(r))

	var created DropMountInfo
	for _, m := range s.listDropMounts(false) {
		if m.ID == newID {
			created = toPublicMount(m, s.mountStatsMap())
			break
		}
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"mount":    created,
		"overview": s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropUpdateMount(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的挂载点 ID")
		return
	}
	mounts := s.mountsByIDMap()
	cur, exists := mounts[id]
	if !exists {
		writeErr(w, http.StatusNotFound, "挂载点不存在")
		return
	}

	var req struct {
		Name            *string `json:"name"`
		Driver          *string `json:"driver"`
		MountPath       *string `json:"mount_path"`
		Endpoint        *string `json:"endpoint"`
		Bucket          *string `json:"bucket"`
		Region          *string `json:"region"`
		AccessKey       *string `json:"access_key"`
		SecretKey       *string `json:"secret_key"`
		UserDirTemplate *string `json:"user_dir_template"`
		IsDefault       *bool   `json:"is_default"`
		Enabled         *bool   `json:"enabled"`
		MaxStorageMB    *int    `json:"max_storage_mb"`
		Note            *string `json:"note"`
	}
	if err := decodeJSON(r, &req, 32768); err != nil {
		writeErr(w, http.StatusBadRequest, "无效的更新参数")
		return
	}

	if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
		cur.Name = strings.TrimSpace(*req.Name)
	}
	if req.Driver != nil {
		d := strings.ToLower(strings.TrimSpace(*req.Driver))
		if d == "local" || d == "s3" || d == "webdav" {
			cur.Driver = d
		}
	}
	if req.MountPath != nil && strings.TrimSpace(*req.MountPath) != "" {
		cur.MountPath = normalizeMountPath(*req.MountPath)
	}
	if req.Endpoint != nil {
		cur.Endpoint = strings.TrimSpace(*req.Endpoint)
	}
	if req.Bucket != nil {
		cur.Bucket = strings.TrimSpace(*req.Bucket)
	}
	if req.Region != nil {
		cur.Region = strings.TrimSpace(*req.Region)
	}
	if req.AccessKey != nil && strings.TrimSpace(*req.AccessKey) != "" {
		cur.AccessKey = strings.TrimSpace(*req.AccessKey)
	}
	if req.SecretKey != nil && strings.TrimSpace(*req.SecretKey) != "" {
		cur.SecretKey = strings.TrimSpace(*req.SecretKey)
	}
	if req.UserDirTemplate != nil && strings.TrimSpace(*req.UserDirTemplate) != "" {
		cur.UserDirTemplate = strings.TrimSpace(*req.UserDirTemplate)
	}
	if req.IsDefault != nil {
		cur.IsDefault = *req.IsDefault
	}
	if req.Enabled != nil {
		cur.Enabled = *req.Enabled
	}
	if req.MaxStorageMB != nil {
		cur.MaxStorageMB = clampIntRange(*req.MaxStorageMB, 0, 1024*1024)
	}
	if req.Note != nil {
		cur.Note = strings.TrimSpace(*req.Note)
	}

	isDefInt, enInt := 0, 0
	if cur.IsDefault {
		isDefInt = 1
	}
	if cur.Enabled {
		enInt = 1
	}
	now := nowISO()
	err := s.store.WithWriteLock(func() error {
		if cur.IsDefault {
			_, _ = s.store.SQL.Exec(`UPDATE drop_mounts SET is_default = 0`)
		}
		_, e := s.store.SQL.Exec(
			`UPDATE drop_mounts SET name=?, driver=?, mount_path=?, endpoint=?, bucket=?, region=?, access_key=?, secret_key=?, user_dir_template=?, is_default=?, enabled=?, max_storage_mb=?, note=?, updated_at=? WHERE id=?`,
			cur.Name, cur.Driver, cur.MountPath, cur.Endpoint, cur.Bucket, cur.Region,
			cur.AccessKey, cur.SecretKey, cur.UserDirTemplate, isDefInt, enInt, cur.MaxStorageMB, cur.Note, now, id,
		)
		return e
	})
	if err != nil {
		writeErr(w, http.StatusConflict, "更新挂载点失败（挂载路径可能重复）")
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.mount_updated", "drop_mount",
		strconv.FormatInt(id, 10), fmt.Sprintf("更新挂载点「%s」(%s)", cur.Name, cur.MountPath), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"mount":    toPublicMount(cur, s.mountStatsMap()),
		"overview": s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropDeleteMount(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的挂载点 ID")
		return
	}
	var itemCnt int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_items WHERE mount_id = ?`, id).Scan(&itemCnt)
	if itemCnt > 0 {
		writeErr(w, http.StatusConflict, fmt.Sprintf("该挂载点下仍有 %d 条投递文件，请先清理后再删除", itemCnt))
		return
	}
	var mountCnt int
	_ = s.store.SQL.QueryRow(`SELECT COUNT(*) FROM drop_mounts`).Scan(&mountCnt)
	if mountCnt <= 1 {
		writeErr(w, http.StatusBadRequest, "至少需保留一个存储挂载点")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM drop_mounts WHERE id = ?`, id)
		return e
	})
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.mount_deleted", "drop_mount",
		strconv.FormatInt(id, 10), fmt.Sprintf("删除远程投递挂载点 #%d", id), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"overview": s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropTestMount(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.requireAdmin(w, r); !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的挂载点 ID")
		return
	}
	mounts := s.mountsByIDMap()
	m, exists := mounts[id]
	if !exists {
		writeErr(w, http.StatusNotFound, "挂载点不存在")
		return
	}
	mountDir, err := safeJoinUnder(s.dropStorageRoot(), fmt.Sprintf("mount_%d", m.ID))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "无效的挂载路径")
		return
	}
	if err := os.MkdirAll(mountDir, 0o750); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":            false,
			"driver":        m.Driver,
			"message":       "本地存储目录不可写: " + err.Error(),
			"writable_path": mountDir,
		})
		return
	}
	msg := fmt.Sprintf("本地目录挂载可用（路径 %s，用户目录模板 %s）", m.MountPath, m.UserDirTemplate)
	if m.Driver == "s3" {
		msg = fmt.Sprintf("S3/R2 挂载点配置有效（Bucket: %s，Endpoint: %s）", m.Bucket, m.Endpoint)
	} else if m.Driver == "webdav" {
		msg = fmt.Sprintf("WebDAV 挂载点配置有效（Endpoint: %s）", m.Endpoint)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"driver":        m.Driver,
		"message":       msg,
		"writable_path": mountDir,
	})
}

func (s *Server) handleAdminDropUpdatePolicy(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	cur := s.getDropPolicy()
	if err := decodeJSON(r, &cur, 65536); err != nil {
		writeErr(w, http.StatusBadRequest, "策略 JSON 格式无效")
		return
	}
	saved, err := s.saveDropPolicy(cur)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "保存策略失败")
		return
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.policy_updated", "drop_policy", "global",
		fmt.Sprintf("更新远程投递配额与访客限流策略 (访客=%v, 清理计划=%s)", saved.Guest.Enabled, saved.CleanupSchedule),
		clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"policy":   saved,
		"overview": s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropClearLockouts(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	var cleared int64
	_ = s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(`DELETE FROM drop_share_attempts`)
		if e == nil {
			cleared, _ = res.RowsAffected()
		}
		return e
	})
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.lockouts_cleared", "drop_security", "lockouts",
		fmt.Sprintf("管理员清空 %d 条分享密码爆破锁定记录", cleared), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"cleared":  cleared,
		"overview": s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropPurgeGuests(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	purged, freed, summary := s.purgeAllGuestItems()
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.guests_purged", "drop_item", "guests", summary, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"purged_items": purged,
		"freed_bytes":  freed,
		"summary":      summary,
		"overview":     s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropCleanup(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	purgedItems, freedBytes, purgedUploads, purgedLockouts, summary := s.runDropCleanup()
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE cron_jobs SET last_run_at = ?, last_status = 'ok', last_summary = ? WHERE id = 'drop_cleanup'`,
			nowISO(), summary,
		)
		return e
	})
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "drop.cleanup_executed", "cron_job", "drop_cleanup", summary, clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"purged_items":    purgedItems,
		"freed_bytes":     freedBytes,
		"purged_uploads":  purgedUploads,
		"purged_lockouts": purgedLockouts,
		"summary":         summary,
		"overview":        s.buildDropAdminOverview(),
	})
}

func (s *Server) handleAdminDropDeleteItem(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAdmin(w, r)
	if !ok {
		return
	}
	id, ok := parsePathID(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "无效的条目 ID")
		return
	}
	item, err := scanDropItem(s.store.SQL.QueryRow(`SELECT `+dropItemSelectCols+` FROM drop_items WHERE id = ?`, id))
	if err != nil {
		writeErr(w, http.StatusNotFound, "投递条目不存在")
		return
	}
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(`DELETE FROM drop_items WHERE id = ?`, item.ID)
		return e
	})
	s.removeDropPhysicalFile(item.StoredRelPath)
	s.writeAudit(&ctx.User.ID, ctx.User.Username, "admin.drop_deleted", "drop_item",
		strconv.FormatInt(item.ID, 10),
		fmt.Sprintf("管理员清理投递文件「%s」(%s)", item.Title, item.VirtualPath), clientIP(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"overview": s.buildDropAdminOverview(),
	})
}
