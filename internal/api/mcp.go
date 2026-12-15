package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/wimotek/nav/internal/probe"
)

// ============================================================
// MCP (Model Context Protocol) JSON-RPC 2.0 / Streamable HTTP
// ============================================================

type mcpToolDef struct {
	Name          string
	Description   string
	ScopeGroup    string
	RequiredScope string
	AdminOnly     bool
	InputSchema   map[string]any
}

type mcpToolOutput struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

type mcpPromptArg struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Required    bool   `json:"required,omitempty"`
}

type mcpPromptDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Arguments   []mcpPromptArg `json:"arguments,omitempty"`
}

type mcpRPCError struct {
	Code    int
	Message string
}

func mcpLinksPropertySchema() map[string]any {
	return map[string]any{
		"type":        "array",
		"description": "可选多连接地址列表（每条含 url、label 名称、note 备注、icon 图标、is_default 是否默认、skip_health_check 是否跳过探活）",
		"items": map[string]any{
			"type":     "object",
			"required": []string{"url"},
			"properties": map[string]any{
				"url":               map[string]any{"type": "string", "description": "连接地址（http/https）"},
				"label":             map[string]any{"type": "string", "description": "简短线路名称，如 主站/内网/备用/文档"},
				"note":              map[string]any{"type": "string", "description": "备注说明，如 需连接 VPN、仅内网可达"},
				"icon":              map[string]any{"type": "string", "enum": []string{"number", "home", "globe", "cloud", "server", "shield", "terminal", "book", "git", "database", "link"}, "description": "辅助图标：默认 number（1/2/3序号）或 Lucide 语义图标"},
				"is_default":        map[string]any{"type": "boolean", "description": "是否为默认主入口"},
				"skip_health_check": map[string]any{"type": "boolean", "description": "是否跳过定期健康探测（内网专用地址建议开启）"},
			},
		},
	}
}

func allMCPTools() []mcpToolDef {
	linksSchema := mcpLinksPropertySchema()
	return []mcpToolDef{
		// ---- Public Enterprise Navigation Tools (user_id = 0) ----
		{
			Name:          "list_site_groups",
			Description:   "列出全站公共收藏夹的所有分组（含层级结构与排序），用于整理公共导航分类。",
			ScopeGroup:    "public",
			RequiredScope: "site:read",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:          "create_site_group",
			Description:   "在全站公共收藏夹中创建新分组（需要管理员 Token 且包含 site:write 权限）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"name":        map[string]any{"type": "string", "description": "分组名称"},
					"icon":        map[string]any{"type": "string", "description": "图标标识，如 folder/terminal/cloud/cpu/briefcase"},
					"description": map[string]any{"type": "string", "description": "分组用途简介"},
					"parent_id":   map[string]any{"type": "integer", "description": "可选父分组 ID（支持多级嵌套）"},
				},
			},
		},
		{
			Name:          "update_site_group",
			Description:   "更新全站公共收藏夹分组的名称、图标、说明或排序（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"group_id"},
				"properties": map[string]any{
					"group_id":    map[string]any{"type": "integer"},
					"name":        map[string]any{"type": "string"},
					"icon":        map[string]any{"type": "string"},
					"description": map[string]any{"type": "string"},
					"sort_order":  map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "delete_site_group",
			Description:   "删除全站公共收藏夹分组（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"group_id"},
				"properties": map[string]any{
					"group_id": map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "list_site_bookmarks",
			Description:   "按内容质量顺序（置顶 → 星级 → 人工 > AI > 规则 → 排序 → 点击量）查询全站公共收藏夹条目，返回评分来源与健康状态。",
			ScopeGroup:    "public",
			RequiredScope: "site:read",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query":         map[string]any{"type": "string", "description": "按标题/URL/描述过滤"},
					"group_id":      map[string]any{"type": "integer", "description": "按分组 ID 过滤"},
					"min_rating":    map[string]any{"type": "integer", "minimum": 0, "maximum": 5},
					"rating_source": map[string]any{"type": "string", "enum": []string{"none", "auto", "ai", "manual"}},
					"unrated_only":  map[string]any{"type": "boolean", "description": "仅返回尚未评分的待评估条目"},
				},
			},
		},
		{
			Name:          "create_site_bookmark",
			Description:   "向全站公共收藏夹新增一条导航书签，支持多连接地址与备注（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"title"},
				"properties": map[string]any{
					"title":       map[string]any{"type": "string"},
					"url":         map[string]any{"type": "string", "description": "默认 URL（若传 links 可省略）"},
					"links":       linksSchema,
					"description": map[string]any{"type": "string"},
					"group_ids":   map[string]any{"type": "array", "items": map[string]any{"type": "integer"}},
					"is_pinned":   map[string]any{"type": "boolean"},
				},
			},
		},
		{
			Name:          "update_site_bookmark",
			Description:   "更新全站公共收藏夹书签的标题、URL、多连接地址、默认线路、描述或所属分组（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id":     map[string]any{"type": "integer"},
					"title":           map[string]any{"type": "string"},
					"url":             map[string]any{"type": "string"},
					"links":           linksSchema,
					"default_link_id": map[string]any{"type": "integer", "description": "切换默认连接地址的 link ID"},
					"description":     map[string]any{"type": "string"},
					"group_ids":       map[string]any{"type": "array", "items": map[string]any{"type": "integer"}},
				},
			},
		},
		{
			Name:          "set_site_bookmark_default_link",
			Description:   "快捷切换公共书签的默认连接地址（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id", "link_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"link_id":     map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "delete_site_bookmark",
			Description:   "删除全站公共收藏夹书签，自动物化所有用户软链接避免死链（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "rate_site_bookmark",
			Description:   `以 AI 渠道对公共书签评定 1-5 星质量分并附理由。系统严格保护人工精修条目（rating_source="manual"），自动跳过绝不覆盖。`,
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id", "rating"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"rating":      map[string]any{"type": "integer", "minimum": 1, "maximum": 5},
					"note":        map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "batch_rate_site_bookmarks",
			Description:   "批量为多条公共书签评定 AI 质量分；严格跳过人工精修锁定项并返回 updated_count 与 skipped_manual_count。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"items"},
				"properties": map[string]any{
					"items": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type":     "object",
							"required": []string{"bookmark_id", "rating"},
							"properties": map[string]any{
								"bookmark_id": map[string]any{"type": "integer"},
								"rating":      map[string]any{"type": "integer", "minimum": 1, "maximum": 5},
								"note":        map[string]any{"type": "string"},
							},
						},
					},
				},
			},
		},
		{
			Name:          "pin_site_bookmark",
			Description:   "以 AI 渠道置顶或取消置顶公共书签（严格遵守人工置顶保护）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id", "is_pinned"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"is_pinned":   map[string]any{"type": "boolean"},
				},
			},
		},
		{
			Name:          "get_quality_summary",
			Description:   "获取公共收藏夹内容质量总览、星级分布、待评分队列与不可达链接清单。",
			ScopeGroup:    "public",
			RequiredScope: "site:read",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:          "set_site_bookmark_icon",
			Description:   "为全站公共书签提交并安全清洗自定义 SVG 图标（或图标 URL），支持 AI 批量美化图标（管理员 + site:write）。",
			ScopeGroup:    "public",
			RequiredScope: "site:write",
			AdminOnly:     true,
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"icon_svg":    map[string]any{"type": "string", "description": "完整 <svg ...>...</svg> 源码（最大 32KB，自动安全校验防 XSS）"},
					"icon_url":    map[string]any{"type": "string", "description": "可选：图标 URL 或 data:image URI"},
				},
			},
		},
		{
			Name:          "batch_set_bookmark_icons",
			Description:   "批量为多条公共或个人书签设置自定义 SVG 图标或图标 URL（严格校验权限与 SVG 安全白名单）。",
			ScopeGroup:    "public",
			RequiredScope: "mcp",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"items"},
				"properties": map[string]any{
					"scope": map[string]any{"type": "string", "enum": []string{"site", "mine"}, "description": "目标作用域，默认 mine"},
					"items": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type":     "object",
							"required": []string{"bookmark_id"},
							"properties": map[string]any{
								"bookmark_id": map[string]any{"type": "integer"},
								"icon_svg":    map[string]any{"type": "string"},
								"icon_url":    map[string]any{"type": "string"},
							},
						},
					},
				},
			},
		},
		{
			Name:          "list_bookmarks_for_icon_curation",
			Description:   "筛选缺少图标或仍使用默认首字母占位图标的书签清单，便于 AI 批量绘制与提交 SVG 图标。",
			ScopeGroup:    "public",
			RequiredScope: "mcp",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"scope":               map[string]any{"type": "string", "enum": []string{"site", "mine"}, "description": "作用域，默认 mine"},
					"only_missing_custom": map[string]any{"type": "boolean", "description": "仅返回缺少自定义图标的书签，默认 true"},
				},
			},
		},

		// ---- Personal Collection & Multi-Desktop Tools ----
		{
			Name:          "list_my_groups",
			Description:   "列出当前 Token 所属用户的个人收藏夹分组（含挂载分组与别名）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:read",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:          "create_my_group",
			Description:   "在个人收藏夹中新建分组或挂载公共分组（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"name":            map[string]any{"type": "string"},
					"icon":            map[string]any{"type": "string"},
					"description":     map[string]any{"type": "string"},
					"parent_id":       map[string]any{"type": "integer"},
					"source_group_id": map[string]any{"type": "integer", "description": "可选：挂载自公共分组的 ID"},
					"alias_name":      map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "update_my_group",
			Description:   "修改个人收藏夹分组的名称、图标、说明或排序（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"group_id"},
				"properties": map[string]any{
					"group_id":    map[string]any{"type": "integer"},
					"name":        map[string]any{"type": "string"},
					"icon":        map[string]any{"type": "string"},
					"description": map[string]any{"type": "string"},
					"sort_order":  map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "delete_my_group",
			Description:   "删除个人收藏夹中的指定分组（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"group_id"},
				"properties": map[string]any{
					"group_id": map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "list_my_bookmarks",
			Description:   "列出当前 Token 所属用户的个人收藏夹书签（支持关键词、分组与公开/私有筛选）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:read",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query":      map[string]any{"type": "string"},
					"group_id":   map[string]any{"type": "integer"},
					"visibility": map[string]any{"type": "string", "enum": []string{"all", "public", "private"}},
				},
			},
		},
		{
			Name:          "create_my_bookmark",
			Description:   "在个人收藏夹新增一条书签，支持多连接地址与备注、公开/私有状态、所属分组与置顶（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"title"},
				"properties": map[string]any{
					"title":       map[string]any{"type": "string"},
					"url":         map[string]any{"type": "string", "description": "默认 URL（若传 links 可省略）"},
					"links":       linksSchema,
					"description": map[string]any{"type": "string"},
					"group_ids":   map[string]any{"type": "array", "items": map[string]any{"type": "integer"}},
					"is_public":   map[string]any{"type": "boolean", "description": "是否允许在个人公开页/自定义域名访客视图中展示，默认 true"},
					"is_pinned":   map[string]any{"type": "boolean"},
				},
			},
		},
		{
			Name:          "update_my_bookmark",
			Description:   "更新个人书签的标题、URL、多连接地址、默认线路、描述、公开状态或分组（修改软链接内容/地址会自动断链落地，绝不回写源书签）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id":     map[string]any{"type": "integer"},
					"title":           map[string]any{"type": "string"},
					"url":             map[string]any{"type": "string"},
					"links":           linksSchema,
					"default_link_id": map[string]any{"type": "integer", "description": "切换默认连接地址的 link ID"},
					"description":     map[string]any{"type": "string"},
					"is_public":       map[string]any{"type": "boolean"},
					"group_ids":       map[string]any{"type": "array", "items": map[string]any{"type": "integer"}},
				},
			},
		},
		{
			Name:          "set_my_bookmark_default_link",
			Description:   "快捷切换个人书签的默认连接地址（若是软链接会自动触发断链落地，不影响源书签）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id", "link_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"link_id":     map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "delete_my_bookmark",
			Description:   "删除当前用户的指定个人书签（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:          "rate_my_bookmark",
			Description:   "为个人书签设置 AI 推荐星级与短评（跳过本人人工锁定项，需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id", "rating"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"rating":      map[string]any{"type": "integer", "minimum": 1, "maximum": 5},
					"note":        map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "list_my_desktops",
			Description:   "列出当前用户的所有自定义个人桌面（名称、是否默认、卡片数量）及其快捷卡片。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:read",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"include_cards": map[string]any{"type": "boolean", "description": "是否同时返回各桌面下的卡片列表，默认 true"},
				},
			},
		},
		{
			Name:          "create_my_desktop",
			Description:   "为当前用户创建一个新的命名个人桌面（例如「研发工作台」「学习资料」）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"name":       map[string]any{"type": "string", "description": "桌面名称（1-32 字）"},
					"is_default": map[string]any{"type": "boolean", "description": "是否设为默认桌面"},
				},
			},
		},
		{
			Name:          "add_desktop_card",
			Description:   "向指定的个人桌面添加一张快捷启动磁贴卡片，支持多连接地址、自定义 SVG 图标与备注（不传 desktop_id 时添加到默认桌面）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"title"},
				"properties": map[string]any{
					"desktop_id": map[string]any{"type": "integer", "description": "目标桌面 ID（可通过 list_my_desktops 获取）"},
					"title":      map[string]any{"type": "string"},
					"url":        map[string]any{"type": "string", "description": "默认 URL（若传 links 可省略）"},
					"links":      linksSchema,
					"subtitle":   map[string]any{"type": "string"},
					"icon_svg":   map[string]any{"type": "string", "description": "可选：完整 <svg>...</svg> 图标代码"},
					"icon_url":   map[string]any{"type": "string"},
					"tile_style": map[string]any{"type": "string", "enum": []string{"auto", "dark", "light", "glass", "ocean", "emerald", "amber", "violet"}},
				},
			},
		},
		{
			Name:          "set_my_bookmark_icon",
			Description:   "为当前用户的个人书签提交自定义 SVG 图标（自动安全清洗防 XSS，需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"icon_svg":    map[string]any{"type": "string", "description": "完整 <svg ...>...</svg> 源码"},
					"icon_url":    map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "set_desktop_card_icon",
			Description:   "为当前用户的个人桌面卡片提交自定义 SVG 图标或图标 URL（需 personal:write）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:write",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"item_id"},
				"properties": map[string]any{
					"item_id":  map[string]any{"type": "integer", "description": "桌面卡片 ID"},
					"icon_svg": map[string]any{"type": "string", "description": "完整 <svg ...>...</svg> 源码"},
					"icon_url": map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "search_bookmarks",
			Description:   "同时检索当前用户的个人收藏夹与企业公共导航中的匹配书签（含多线路名称、备注与 URL）。",
			ScopeGroup:    "personal",
			RequiredScope: "personal:read",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"query"},
				"properties": map[string]any{
					"query":        map[string]any{"type": "string"},
					"include_site": map[string]any{"type": "boolean", "description": "是否同时检索公共导航，默认 true"},
				},
			},
		},

		// ---- Shared Utility ----
		{
			Name:          "probe_link_health",
			Description:   "探测任意 http/https 链接的可达性与响应状态码（内置 SSRF 与内网元数据防护）。",
			ScopeGroup:    "utility",
			RequiredScope: "mcp",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"url"},
				"properties": map[string]any{
					"url": map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:          "probe_bookmark_endpoints",
			Description:   "探测指定书签的单个或全部连接地址，并返回四态聚合结果（ok / degraded / unreachable / unknown）与逐条线路明细。",
			ScopeGroup:    "utility",
			RequiredScope: "mcp",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"bookmark_id"},
				"properties": map[string]any{
					"bookmark_id": map[string]any{"type": "integer"},
					"link_id":     map[string]any{"type": "integer", "description": "可选：仅探测单条连接 ID"},
				},
			},
		},
	}
}

func mcpPromptsList() []mcpPromptDef {
	return []mcpPromptDef{
		{
			Name:        "manage_public_navigation",
			Description: "企业公共收藏夹 Agent 运营标准提示词（含分组规范、去重、健康探活与人工评分锁定保护准则）",
			Arguments: []mcpPromptArg{
				{Name: "task", Description: "本次希望 Agent 执行的公共导航管理目标", Required: false},
			},
		},
		{
			Name:        "manage_personal_bookmarks",
			Description: "个人收藏夹与多桌面 Agent 整理标准提示词（使用个人自有 Token 管理书签、隐私可见性与多桌面）",
			Arguments: []mcpPromptArg{
				{Name: "goal", Description: "本次希望整理的个人收藏或桌面目标", Required: false},
			},
		},
		{
			Name:        "audit_and_rate_links",
			Description: "公共导航质量巡检与 AI 批量评分标准工作流（严格跳过人工精修条目）",
			Arguments:   []mcpPromptArg{},
		},
		{
			Name:        "curate_svg_icons",
			Description: "AI 批量设计并提交精美自定义 SVG 书签图标的标准工作流",
			Arguments: []mcpPromptArg{
				{Name: "scope", Description: "目标作用域：mine 或 site", Required: false},
			},
		},
	}
}

func buildMCPPromptMessages(name string, args map[string]any) map[string]any {
	switch name {
	case "manage_public_navigation":
		task := mcpStringArg(args, "task")
		if task == "" {
			task = "请协助整理并维护企业公共收藏夹"
		}
		return map[string]any{
			"description": "企业公共收藏夹 AI Agent 运营规范",
			"messages": []map[string]any{
				{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": "你是企业导航平台的「公共收藏夹运营 Agent」。请严格遵循以下操作准则使用 MCP 工具：\n" +
							"1. 先读后写：执行任何新增或调整前，先调用 list_site_groups 和 list_site_bookmarks 了解现有分类和链接，避免重复录入相同 URL。\n" +
							"2. 先探活再上架：新增公共链接前，调用 probe_link_health 确认目标 URL 可达且返回正常状态码；对不可达条目在描述中标注或提醒管理员确认。\n" +
							"3. 尊重人工精修保护：调用 rate_site_bookmark / batch_rate_site_bookmarks / pin_site_bookmark 时，系统会自动跳过 rating_source=\"manual\" 或 pin_source=\"manual\" 的条目，切勿尝试覆盖人工决策。\n" +
							"4. 清晰分类与文案：标题简洁（≤16字），描述一句话概括核心用途，精准归入最匹配的 group_ids。\n" +
							"5. 删除谨慎：仅在用户明确要求时调用 delete_site_bookmark / delete_site_group，删除后向用户汇报被物化的下游软链接数量。\n\n" +
							"当前任务：" + task,
					},
				},
			},
		}
	case "manage_personal_bookmarks":
		goal := mcpStringArg(args, "goal")
		if goal == "" {
			goal = "整理我的个人收藏夹与多桌面快捷入口"
		}
		return map[string]any{
			"description": "个人收藏夹与多桌面管理 Agent 规范",
			"messages": []map[string]any{
				{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": "你是用户的「个人书签与桌面整理助手」，当前使用用户自有个人 Token 仅访问本人数据（无法修改企业公共导航）。请遵守：\n" +
							"1. 盘点现状：先调用 list_my_groups、list_my_bookmarks 和 list_my_desktops 了解当前分组、书签和多桌面布局。\n" +
							"2. 严守隐私边界：涉及财务、内部凭据、私人笔记或未明确可公开的链接，调用 create_my_bookmark / update_my_bookmark 时务必设置 is_public: false，防止暴露在个人公开页或自定义域名访客视图中。\n" +
							"3. 多桌面协同：将高频工具按场景归类到不同命名桌面（可调用 create_my_desktop 创建新桌面，再用 add_desktop_card 添加卡片）。\n" +
							"4. 避免重复：新增前先用 search_bookmarks 检查是否已在个人收藏或公共导航中存在。\n" +
							"5. 输出简洁总结：操作完成后用清晰列表汇报新增、更新或归档的条目。\n\n" +
							"当前目标：" + goal,
					},
				},
			},
		}
	case "audit_and_rate_links":
		return map[string]any{
			"description": "内容质量巡检与 AI 评分工作流",
			"messages": []map[string]any{
				{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": "请执行一次完整的企业公共导航内容质量巡检：\n" +
							"Step 1: 调用 get_quality_summary 获取未评分条目 (unrated) 与低分/不可达条目 (low_quality)。\n" +
							"Step 2: 对疑似异常或待评估链接调用 probe_link_health 验证实际可达性。\n" +
							"Step 3: 按 1-5 星标准（5★ 核心高频且高可用；4★ 重要团队工具；3★ 常规可用资源；2★ 边缘/描述缺失；1★ 不可达/待下线）调用 batch_rate_site_bookmarks 写入评分与简明中文理由。\n" +
							"Step 4: 汇总汇报更新条数、被保护跳过的人工精修条数，以及建议清理或修复的死链清单。",
					},
				},
			},
		}
	case "curate_svg_icons":
		sc := mcpStringArg(args, "scope")
		if sc != "site" {
			sc = "mine"
		}
		return map[string]any{
			"description": "AI 批量设计与提交 SVG 书签图标工作流",
			"messages": []map[string]any{
				{
					"role": "user",
					"content": map[string]any{
						"type": "text",
						"text": "请为导航书签批量设计并提交清晰、克制、现代风格的自定义 SVG 图标（scope=" + sc + "）：\n" +
							"1. 先调用 list_bookmarks_for_icon_curation 列出缺少精美图标的条目。\n" +
							"2. 为每个服务设计 64x64 viewBox 的矢量 SVG 图标（仅使用 svg/g/path/rect/circle/polygon/linearGradient 等基础标签，禁止 script/style/外链）。\n" +
							"3. 调用 set_my_bookmark_icon / set_site_bookmark_icon 或 batch_set_bookmark_icons 提交 SVG，并返回更新汇总。",
					},
				},
			},
		}
	default:
		return nil
	}
}

func mcpHasScope(ctx AuthContext, requiredScope string) bool {
	if ctx.User == nil {
		return false
	}
	isAdmin := ctx.User.Role == "owner" || ctx.User.Role == "admin"
	if requiredScope == "site:write" && !isAdmin {
		return false
	}
	if ctx.Method != "api_token" {
		return true
	}
	normalized := sanitizeTokenScopes(ctx.TokenScopes, ctx.User.Role)
	for _, part := range strings.Split(normalized, ",") {
		if strings.TrimSpace(part) == requiredScope {
			return true
		}
	}
	return false
}

func listAllowedMCPTools(ctx AuthContext) []mcpToolOutput {
	isAdmin := ctx.User != nil && (ctx.User.Role == "owner" || ctx.User.Role == "admin")
	out := make([]mcpToolOutput, 0)
	for _, tool := range allMCPTools() {
		if tool.AdminOnly && !isAdmin {
			continue
		}
		if !mcpHasScope(ctx, tool.RequiredScope) {
			continue
		}
		schema := tool.InputSchema
		if schema == nil {
			schema = map[string]any{"type": "object", "properties": map[string]any{}}
		}
		out = append(out, mcpToolOutput{
			Name:        tool.Name,
			Description: tool.Description,
			InputSchema: schema,
		})
	}
	return out
}

func negotiateMCPProtocolVersion(requested string) string {
	switch strings.TrimSpace(requested) {
	case "2024-11-05", "2025-03-26", "2025-06-18":
		return strings.TrimSpace(requested)
	default:
		return "2025-03-26"
	}
}

func (s *Server) handleMCPMethodNotAllowed(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Allow", "POST, DELETE")
	writeErr(w, http.StatusMethodNotAllowed, "Use POST /api/mcp for JSON-RPC 2.0 requests")
}

func (s *Server) handleMCPDelete(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMCP(w http.ResponseWriter, r *http.Request) {
	ctx, ok := s.requireAuth(w, r)
	if !ok {
		return
	}
	var rpc struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Method  string          `json:"method"`
		Params  map[string]any  `json:"params"`
	}
	if err := decodeJSON(r, &rpc, 512*1024); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"jsonrpc": "2.0",
			"id":      nil,
			"error":   map[string]any{"code": -32700, "message": "Parse error"},
		})
		return
	}

	jsonrpcVer := rpc.JSONRPC
	if jsonrpcVer == "" {
		jsonrpcVer = "2.0"
	}
	trimmedID := bytes.TrimSpace(rpc.ID)
	isNotification := strings.HasPrefix(rpc.Method, "notifications/") || len(trimmedID) == 0 || string(trimmedID) == "null"
	if isNotification {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	var rpcID any
	if err := json.Unmarshal(trimmedID, &rpcID); err != nil {
		rpcID = nil
	}
	if rpc.Params == nil {
		rpc.Params = map[string]any{}
	}

	reply := func(result any) {
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": jsonrpcVer,
			"id":      rpcID,
			"result":  result,
		})
	}
	replyErr := func(code int, msg string) {
		writeJSON(w, http.StatusOK, map[string]any{
			"jsonrpc": jsonrpcVer,
			"id":      rpcID,
			"error":   map[string]any{"code": code, "message": msg},
		})
	}

	switch rpc.Method {
	case "initialize":
		protoVer := negotiateMCPProtocolVersion(mcpStringArg(rpc.Params, "protocolVersion"))
		reply(map[string]any{
			"protocolVersion": protoVer,
			"capabilities": map[string]any{
				"tools":   map[string]any{},
				"prompts": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    "nav-mcp-server",
				"version": "2.0.0",
			},
			"instructions": "企业导航与个人收藏夹 MCP 服务。管理员 Token 可管理全站公共收藏夹 (*_site_*) 与内容质量评分；所有用户均可通过自有个人 Token 管理本人收藏夹分组、书签及多桌面 (*_my_* / add_desktop_card)。调用 prompts/list 可获取推荐 Agent 提示词。",
		})
	case "ping":
		reply(map[string]any{})
	case "tools/list":
		reply(map[string]any{"tools": listAllowedMCPTools(ctx)})
	case "prompts/list":
		reply(map[string]any{"prompts": mcpPromptsList()})
	case "prompts/get":
		promptName := mcpStringArg(rpc.Params, "name")
		promptArgs := mcpMapArg(rpc.Params, "arguments")
		detail := buildMCPPromptMessages(promptName, promptArgs)
		if detail == nil {
			replyErr(-32602, "Unknown prompt: "+promptName)
			return
		}
		reply(detail)
	case "resources/list":
		reply(map[string]any{"resources": []any{}})
	case "resources/templates/list":
		reply(map[string]any{"resourceTemplates": []any{}})
	case "tools/call":
		toolName := mcpStringArg(rpc.Params, "name")
		args := mcpMapArg(rpc.Params, "arguments")
		output, rpcErr := s.executeMCPTool(r.Context(), ctx, clientIP(r), toolName, args)
		if rpcErr != nil {
			replyErr(rpcErr.Code, rpcErr.Message)
			return
		}
		b, _ := json.MarshalIndent(output, "", "  ")
		reply(map[string]any{
			"content": []map[string]any{{"type": "text", "text": string(b)}},
		})
	default:
		replyErr(-32601, "Method not found: "+rpc.Method)
	}
}

// ---- Argument parsing helpers ----

func mcpStringArg(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprintf("%v", v)
}

func mcpOptStringArg(m map[string]any, key string) (string, bool) {
	if m == nil {
		return "", false
	}
	v, ok := m[key]
	if !ok || v == nil {
		return "", false
	}
	if s, ok := v.(string); ok {
		return s, true
	}
	return "", false
}

func mcpInt64Arg(m map[string]any, key string) (int64, bool) {
	if m == nil {
		return 0, false
	}
	v, ok := m[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return int64(n), true
	case int64:
		return n, true
	case int:
		return int64(n), true
	case json.Number:
		if parsed, err := n.Int64(); err == nil {
			return parsed, true
		}
	case string:
		if parsed, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64); err == nil {
			return parsed, true
		}
	}
	return 0, false
}

func mcpBoolArg(m map[string]any, key string, def bool) bool {
	if m == nil {
		return def
	}
	v, ok := m[key]
	if !ok || v == nil {
		return def
	}
	if b, ok := v.(bool); ok {
		return b
	}
	return def
}

func mcpOptBoolArg(m map[string]any, key string) (bool, bool) {
	if m == nil {
		return false, false
	}
	v, ok := m[key]
	if !ok || v == nil {
		return false, false
	}
	if b, ok := v.(bool); ok {
		return b, true
	}
	return false, false
}

func mcpMapArg(m map[string]any, key string) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	if sub, ok := m[key].(map[string]any); ok && sub != nil {
		return sub
	}
	return map[string]any{}
}

func mcpInt64SliceArg(m map[string]any, key string) ([]int64, bool) {
	if m == nil {
		return nil, false
	}
	raw, ok := m[key]
	if !ok || raw == nil {
		return nil, false
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil, false
	}
	out := make([]int64, 0, len(arr))
	for _, item := range arr {
		switch n := item.(type) {
		case float64:
			if int64(n) > 0 {
				out = append(out, int64(n))
			}
		case int64:
			if n > 0 {
				out = append(out, n)
			}
		case int:
			if n > 0 {
				out = append(out, int64(n))
			}
		case string:
			if parsed, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64); err == nil && parsed > 0 {
				out = append(out, parsed)
			}
		}
	}
	return out, true
}

func mcpParseLinks(raw any) []BookmarkEndpointInput {
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]BookmarkEndpointInput, 0, len(arr))
	for _, item := range arr {
		obj, ok := item.(map[string]any)
		if !ok || obj == nil {
			continue
		}
		out = append(out, BookmarkEndpointInput{
			URL:             mcpStringArg(obj, "url"),
			Label:           mcpStringArg(obj, "label"),
			Note:            mcpStringArg(obj, "note"),
			Icon:            mcpStringArg(obj, "icon"),
			IsDefault:       mcpBoolArg(obj, "is_default", false),
			SkipHealthCheck: mcpBoolArg(obj, "skip_health_check", false),
		})
	}
	return out
}

func mcpMatchesQuery(b ResolvedBookmark, q string) bool {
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

func mcpContainsInt64(slice []int64, target int64) bool {
	for _, v := range slice {
		if v == target {
			return true
		}
	}
	return false
}

func mcpAssertAuthorized(ctx AuthContext, toolName, requiredScope string, adminOnly bool) *mcpRPCError {
	isAdmin := ctx.User != nil && (ctx.User.Role == "owner" || ctx.User.Role == "admin")
	if adminOnly && !isAdmin {
		return &mcpRPCError{
			Code:    -32003,
			Message: fmt.Sprintf("工具 %s 仅限管理员调用（当前账号为普通用户，请使用个人收藏夹工具 *_my_*）", toolName),
		}
	}
	if !mcpHasScope(ctx, requiredScope) {
		return &mcpRPCError{
			Code:    -32003,
			Message: fmt.Sprintf("当前 API Token 缺少所需权限 %q，无法调用 %s", requiredScope, toolName),
		}
	}
	return nil
}

func (s *Server) mcpCreateGroup(ctx AuthContext, targetUID int64, args map[string]any, auditAction, targetType, ip string) (any, *mcpRPCError) {
	if targetUID != 0 {
		if allowed, used, limit := s.checkPersonalQuota(ctx.User, "groups"); !allowed {
			return nil, &mcpRPCError{Code: -32003, Message: fmt.Sprintf("个人分组配额已满 (%d/%d)", used, limit)}
		}
	}
	name := strings.TrimSpace(mcpStringArg(args, "name"))
	var parentID *int64
	if pid, ok := mcpInt64Arg(args, "parent_id"); ok && pid > 0 {
		parentID = &pid
	}
	var srcGroupID *int64
	if sid, ok := mcpInt64Arg(args, "source_group_id"); ok && sid > 0 {
		srcGroupID = &sid
		if name == "" {
			_ = s.store.SQL.QueryRow(`SELECT name FROM groups WHERE id = ?`, sid).Scan(&name)
		}
	}
	if name == "" {
		return nil, &mcpRPCError{Code: -32602, Message: "分组名称 name 不能为空"}
	}
	icon := strings.TrimSpace(mcpStringArg(args, "icon"))
	if icon == "" {
		icon = "folder"
	}
	desc := strings.TrimSpace(mcpStringArg(args, "description"))
	var aliasArg any
	if a := strings.TrimSpace(mcpStringArg(args, "alias_name")); a != "" {
		aliasArg = a
	}
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO groups (user_id, parent_id, source_group_id, name, icon, description, alias_name, sort_order, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
			targetUID, parentID, srcGroupID, name, icon, desc, aliasArg, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		return nil
	})
	if err != nil {
		return nil, &mcpRPCError{Code: -32000, Message: "创建分组失败: " + err.Error()}
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, auditAction, targetType, fmt.Sprintf("%d", newID), "MCP 新建分组「"+name+"」", ip)
	for _, g := range s.listGroups(targetUID) {
		if g.ID == newID {
			return g, nil
		}
	}
	return ResolvedGroup{ID: newID, UserID: targetUID, Name: name, EffectiveName: name, Icon: icon, EffectiveIcon: icon, Description: desc}, nil
}

func (s *Server) mcpUpdateGroup(expectedUID int64, args map[string]any, notFoundMsg, wrongOwnerMsg string) (any, *mcpRPCError) {
	groupID, ok := mcpInt64Arg(args, "group_id")
	if !ok || groupID <= 0 {
		return nil, &mcpRPCError{Code: -32602, Message: "group_id 参数无效"}
	}
	var ownerUID int64
	if err := s.store.SQL.QueryRow(`SELECT user_id FROM groups WHERE id = ?`, groupID).Scan(&ownerUID); err != nil {
		return nil, &mcpRPCError{Code: -32601, Message: notFoundMsg}
	}
	if ownerUID != expectedUID {
		return nil, &mcpRPCError{Code: -32003, Message: wrongOwnerMsg}
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		if name, has := mcpOptStringArg(args, "name"); has && strings.TrimSpace(name) != "" {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET name = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(name), now, groupID)
		}
		if icon, has := mcpOptStringArg(args, "icon"); has {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET icon = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(icon), now, groupID)
		}
		if desc, has := mcpOptStringArg(args, "description"); has {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET description = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(desc), now, groupID)
		}
		if so, has := mcpInt64Arg(args, "sort_order"); has {
			_, _ = s.store.SQL.Exec(`UPDATE groups SET sort_order = ?, updated_at = ? WHERE id = ?`, int(so), now, groupID)
		}
		return nil
	})
	for _, g := range s.listGroups(ownerUID) {
		if g.ID == groupID {
			return g, nil
		}
	}
	return map[string]any{"ok": true, "group_id": groupID}, nil
}

func (s *Server) mcpDeleteGroup(expectedUID int64, args map[string]any, notFoundMsg, wrongOwnerMsg string) (any, *mcpRPCError) {
	groupID, ok := mcpInt64Arg(args, "group_id")
	if !ok || groupID <= 0 {
		return nil, &mcpRPCError{Code: -32602, Message: "group_id 参数无效"}
	}
	var ownerUID int64
	var isLocked int
	if err := s.store.SQL.QueryRow(`SELECT user_id, is_locked FROM groups WHERE id = ?`, groupID).Scan(&ownerUID, &isLocked); err != nil {
		return nil, &mcpRPCError{Code: -32601, Message: notFoundMsg}
	}
	if ownerUID != expectedUID {
		return nil, &mcpRPCError{Code: -32003, Message: wrongOwnerMsg}
	}
	if isLocked != 0 {
		return nil, &mcpRPCError{Code: -32003, Message: "该分组已锁定禁止删除，请先解锁"}
	}
	_ = s.store.WithWriteLock(func() error {
		_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE group_id = ?`, groupID)
		_, _ = s.store.SQL.Exec(`UPDATE groups SET parent_id = NULL WHERE parent_id = ?`, groupID)
		_, e := s.store.SQL.Exec(`DELETE FROM groups WHERE id = ?`, groupID)
		return e
	})
	return map[string]any{"ok": true, "deleted_group_id": groupID}, nil
}

func (s *Server) mcpCreateBookmark(ctx AuthContext, targetUID int64, args map[string]any, auditAction, targetType, ip string) (any, *mcpRPCError) {
	if targetUID != 0 {
		if allowed, used, limit := s.checkPersonalQuota(ctx.User, "bookmarks"); !allowed {
			return nil, &mcpRPCError{Code: -32003, Message: fmt.Sprintf("个人书签配额已满 (%d/%d)", used, limit)}
		}
	}
	links := mcpParseLinks(args["links"])
	rawURL := strings.TrimSpace(mcpStringArg(args, "url"))
	if rawURL == "" && len(links) > 0 {
		for _, l := range links {
			if l.IsDefault && isValidHTTPURL(l.URL) {
				rawURL = strings.TrimSpace(l.URL)
				break
			}
		}
		if rawURL == "" {
			rawURL = strings.TrimSpace(links[0].URL)
		}
	}
	if !isValidHTTPURL(rawURL) {
		return nil, &mcpRPCError{Code: -32602, Message: "必须提供有效的 http/https URL（url 或 links）"}
	}
	title := strings.TrimSpace(mcpStringArg(args, "title"))
	if title == "" {
		if u, err := url.Parse(rawURL); err == nil && u.Hostname() != "" {
			title = u.Hostname()
		} else {
			title = rawURL
		}
	}
	desc := strings.TrimSpace(mcpStringArg(args, "description"))
	iconURL, iconErr := resolveIconInput(mcpStringArg(args, "icon_url"), mcpStringArg(args, "icon_svg"), title)
	if iconErr != nil {
		return nil, &mcpRPCError{Code: -32602, Message: iconErr.Error()}
	}
	isPub := 1
	if targetUID != 0 && !mcpBoolArg(args, "is_public", true) {
		isPub = 0
	}
	isPin := 0
	pinSrc := "none"
	if mcpBoolArg(args, "is_pinned", false) {
		isPin = 1
		pinSrc = "ai"
	}
	groupIDs, _ := mcpInt64SliceArg(args, "group_ids")
	now := nowISO()
	var newID int64
	err := s.store.WithWriteLock(func() error {
		res, e := s.store.SQL.Exec(
			`INSERT INTO bookmarks (user_id, title, url, canonical_url, description, icon_url, is_public, is_pinned, pin_source, rating, rating_source, rating_note, sort_order, health_status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'none', '', 0, 'unknown', ?, ?)`,
			targetUID, title, rawURL, canonicalizeURL(rawURL), desc, iconURL, isPub, isPin, pinSrc, now, now,
		)
		if e != nil {
			return e
		}
		newID, _ = res.LastInsertId()
		if e := s.syncBookmarkLinks(newID, rawURL, links); e != nil {
			return e
		}
		for _, gid := range groupIDs {
			_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, newID, gid)
		}
		return nil
	})
	if err != nil {
		return nil, &mcpRPCError{Code: -32000, Message: "创建书签失败: " + err.Error()}
	}
	bm, _ := s.getRawBookmark(newID)
	s.writeAudit(&ctx.User.ID, ctx.User.Username, auditAction, targetType, fmt.Sprintf("%d", newID), fmt.Sprintf("MCP 新增书签「%s」", title), ip)
	return bm, nil
}

func (s *Server) mcpUpdateBookmark(expectedUID int64, args map[string]any, notFoundMsg, wrongOwnerMsg string) (any, *mcpRPCError) {
	bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
	if !ok || bookmarkID <= 0 {
		return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
	}
	cur, err := s.getRawBookmark(bookmarkID)
	if err != nil {
		return nil, &mcpRPCError{Code: -32601, Message: notFoundMsg}
	}
	if cur.UserID != expectedUID {
		return nil, &mcpRPCError{Code: -32003, Message: wrongOwnerMsg}
	}

	title := cur.Title
	if t, has := mcpOptStringArg(args, "title"); has && strings.TrimSpace(t) != "" {
		title = strings.TrimSpace(t)
	}
	rawURL := cur.URL
	if u, has := mcpOptStringArg(args, "url"); has && isValidHTTPURL(u) {
		rawURL = strings.TrimSpace(u)
	}
	links := mcpParseLinks(args["links"])
	if len(links) > 0 {
		for _, l := range links {
			if l.IsDefault && isValidHTTPURL(l.URL) {
				rawURL = strings.TrimSpace(l.URL)
				break
			}
		}
	}
	desc := cur.Description
	if d, has := mcpOptStringArg(args, "description"); has {
		desc = strings.TrimSpace(d)
	}
	iconURL := cur.IconURL
	if rawSVG, hasSVG := mcpOptStringArg(args, "icon_svg"); hasSVG && strings.TrimSpace(rawSVG) != "" {
		safeURI, svgErr := sanitizeSVGIcon(rawSVG)
		if svgErr != nil {
			return nil, &mcpRPCError{Code: -32602, Message: svgErr.Error()}
		}
		iconURL = safeURI
	} else if rawIconURL, hasIconURL := mcpOptStringArg(args, "icon_url"); hasIconURL {
		safeURI, iconErr := resolveIconInput(rawIconURL, "", title)
		if iconErr != nil {
			return nil, &mcpRPCError{Code: -32602, Message: iconErr.Error()}
		}
		iconURL = safeURI
	}
	isPub := 0
	if cur.IsPublic {
		isPub = 1
	}
	if expectedUID != 0 {
		if pub, has := mcpOptBoolArg(args, "is_public"); has {
			if pub {
				isPub = 1
			} else {
				isPub = 0
			}
		}
	}
	defaultLinkID, hasDefLink := mcpInt64Arg(args, "default_link_id")
	groupIDs, hasGroups := mcpInt64SliceArg(args, "group_ids")
	detached := cur.SourceID != nil
	now := nowISO()

	err = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE bookmarks SET source_id = NULL, title = ?, url = ?, canonical_url = ?, description = ?, icon_url = ?, is_public = ?, updated_at = ? WHERE id = ?`,
			title, rawURL, canonicalizeURL(rawURL), desc, iconURL, isPub, now, bookmarkID,
		)
		if e != nil {
			return e
		}
		if len(links) > 0 {
			if e := s.syncBookmarkLinks(bookmarkID, rawURL, links); e != nil {
				return e
			}
		} else if detached {
			if e := s.syncBookmarkLinks(bookmarkID, rawURL, nil); e != nil {
				return e
			}
		}
		if hasDefLink && defaultLinkID > 0 {
			var chosenURL string
			if s.store.SQL.QueryRow(`SELECT url FROM bookmark_links WHERE id = ? AND bookmark_id = ?`, defaultLinkID, bookmarkID).Scan(&chosenURL) == nil {
				_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 0 WHERE bookmark_id = ?`, bookmarkID)
				_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 1, updated_at = ? WHERE id = ?`, now, defaultLinkID)
				_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET url = ?, canonical_url = ?, updated_at = ? WHERE id = ?`, chosenURL, canonicalizeURL(chosenURL), now, bookmarkID)
			}
		}
		if hasGroups {
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE bookmark_id = ?`, bookmarkID)
			for _, gid := range groupIDs {
				_, _ = s.store.SQL.Exec(`INSERT OR IGNORE INTO bookmark_groups (bookmark_id, group_id) VALUES (?, ?)`, bookmarkID, gid)
			}
		}
		return nil
	})
	if err != nil {
		return nil, &mcpRPCError{Code: -32000, Message: "更新书签失败: " + err.Error()}
	}
	updated, _ := s.getRawBookmark(bookmarkID)
	if expectedUID == 0 {
		return updated, nil
	}
	return map[string]any{"bookmark": updated, "detached_from_soft_link": detached}, nil
}

func (s *Server) mcpSetDefaultLink(ctx AuthContext, expectedUID int64, args map[string]any, auditAction, targetType, ip string) (any, *mcpRPCError) {
	bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
	linkID, ok2 := mcpInt64Arg(args, "link_id")
	if !ok || !ok2 || bookmarkID <= 0 || linkID <= 0 {
		return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 与 link_id 必须为正整数"}
	}
	cur, err := s.getRawBookmark(bookmarkID)
	if err != nil {
		return nil, &mcpRPCError{Code: -32601, Message: "书签不存在"}
	}
	if cur.UserID != expectedUID {
		return nil, &mcpRPCError{Code: -32003, Message: "无权操作目标书签"}
	}
	detached := cur.SourceID != nil
	targetLinkOwner := bookmarkID
	if cur.SourceID != nil {
		targetLinkOwner = *cur.SourceID
	}
	var chosenURL string
	if err := s.store.SQL.QueryRow(`SELECT url FROM bookmark_links WHERE id = ? AND bookmark_id = ?`, linkID, targetLinkOwner).Scan(&chosenURL); err != nil {
		return nil, &mcpRPCError{Code: -32601, Message: "连接线路不存在"}
	}
	now := nowISO()
	_ = s.store.WithWriteLock(func() error {
		if detached {
			srcLinks := s.listBookmarkLinks(targetLinkOwner, cur.URL)
			inputs := make([]BookmarkEndpointInput, 0, len(srcLinks))
			for _, l := range srcLinks {
				inputs = append(inputs, BookmarkEndpointInput{
					URL:             l.URL,
					Label:           l.Label,
					Note:            l.Note,
					Icon:            l.Icon,
					IsDefault:       l.ID == linkID,
					SkipHealthCheck: l.SkipHealthCheck,
				})
			}
			_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET source_id = NULL, url = ?, canonical_url = ?, updated_at = ? WHERE id = ?`, chosenURL, canonicalizeURL(chosenURL), now, bookmarkID)
			_ = s.syncBookmarkLinks(bookmarkID, chosenURL, inputs)
			return nil
		}
		_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 0 WHERE bookmark_id = ?`, bookmarkID)
		_, _ = s.store.SQL.Exec(`UPDATE bookmark_links SET is_default = 1, updated_at = ? WHERE id = ?`, now, linkID)
		_, _ = s.store.SQL.Exec(`UPDATE bookmarks SET url = ?, canonical_url = ?, updated_at = ? WHERE id = ?`, chosenURL, canonicalizeURL(chosenURL), now, bookmarkID)
		return nil
	})
	updated, _ := s.getRawBookmark(bookmarkID)
	if updated == nil {
		updated = cur
	}
	s.writeAudit(&ctx.User.ID, ctx.User.Username, auditAction, targetType, fmt.Sprintf("%d", bookmarkID), fmt.Sprintf("MCP 切换书签「%s」默认地址为 %s", updated.Title, updated.URL), ip)
	if expectedUID == 0 {
		return updated, nil
	}
	return map[string]any{"bookmark": updated, "detached_from_soft_link": detached}, nil
}

func (s *Server) mcpRateBookmarkAI(ctx AuthContext, expectedUID int64, bookmarkID int64, rating int, note string) (map[string]any, bool, bool, *mcpRPCError) {
	if rating < 1 || rating > 5 {
		return nil, false, false, &mcpRPCError{Code: -32602, Message: "rating 必须在 1-5 之间"}
	}
	cur, err := s.getRawBookmark(bookmarkID)
	if err != nil {
		return nil, false, false, &mcpRPCError{Code: -32601, Message: "书签不存在"}
	}
	if cur.UserID != expectedUID {
		return nil, false, false, &mcpRPCError{Code: -32003, Message: "无权评分目标书签"}
	}
	if cur.RatingSource == "manual" {
		return map[string]any{
			"updated": false,
			"skipped": true,
			"reason":  "manual_protected",
			"bookmark": map[string]any{
				"id":            cur.ID,
				"title":         cur.Title,
				"rating":        cur.Rating,
				"rating_source": cur.RatingSource,
				"rating_note":   cur.RatingNote,
			},
		}, false, true, nil
	}
	now := nowISO()
	ratedBy := "mcp:" + ctx.User.Username
	_ = s.store.WithWriteLock(func() error {
		_, e := s.store.SQL.Exec(
			`UPDATE bookmarks SET rating = ?, rating_source = 'ai', rating_note = ?, rated_at = ?, rated_by = ?, updated_at = ? WHERE id = ?`,
			rating, strings.TrimSpace(note), now, ratedBy, now, bookmarkID,
		)
		return e
	})
	updated, _ := s.getRawBookmark(bookmarkID)
	if updated == nil {
		updated = cur
	}
	return map[string]any{
		"updated": true,
		"skipped": false,
		"reason":  nil,
		"bookmark": map[string]any{
			"id":            updated.ID,
			"title":         updated.Title,
			"rating":        updated.Rating,
			"rating_source": updated.RatingSource,
			"rating_note":   updated.RatingNote,
		},
	}, true, false, nil
}

func (s *Server) executeMCPTool(reqCtx context.Context, ctx AuthContext, ip, toolName string, args map[string]any) (any, *mcpRPCError) {
	switch toolName {
	// ============== PUBLIC SITE NAVIGATION ==============
	case "list_site_groups":
		if e := mcpAssertAuthorized(ctx, toolName, "site:read", false); e != nil {
			return nil, e
		}
		return s.listGroups(0), nil

	case "create_site_group":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpCreateGroup(ctx, 0, args, "mcp.create_site_group", "site_group", ip)

	case "update_site_group":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpUpdateGroup(0, args, "公共分组不存在", "目标分组不属于公共收藏夹")

	case "delete_site_group":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpDeleteGroup(0, args, "公共分组不存在", "目标分组不属于公共收藏夹")

	case "list_site_bookmarks":
		if e := mcpAssertAuthorized(ctx, toolName, "site:read", false); e != nil {
			return nil, e
		}
		q := strings.ToLower(strings.TrimSpace(mcpStringArg(args, "query")))
		groupID, hasGroup := mcpInt64Arg(args, "group_id")
		minRating, hasMinRating := mcpInt64Arg(args, "min_rating")
		ratingSrc := strings.TrimSpace(mcpStringArg(args, "rating_source"))
		unratedOnly := mcpBoolArg(args, "unrated_only", false)

		out := make([]ResolvedBookmark, 0)
		for _, b := range s.listBookmarks(0, false) {
			if !mcpMatchesQuery(b, q) {
				continue
			}
			if hasGroup && !mcpContainsInt64(b.GroupIDs, groupID) {
				continue
			}
			if hasMinRating && int64(b.Rating) < minRating {
				continue
			}
			if ratingSrc != "" && b.RatingSource != ratingSrc {
				continue
			}
			if unratedOnly && b.RatingSource != "none" && b.Rating != 0 {
				continue
			}
			out = append(out, b)
		}
		return out, nil

	case "create_site_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpCreateBookmark(ctx, 0, args, "mcp.create_site_bookmark", "site_bookmark", ip)

	case "update_site_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpUpdateBookmark(0, args, "公共书签不存在", "目标书签不属于公共收藏夹，请改用个人工具")

	case "set_site_bookmark_default_link":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		return s.mcpSetDefaultLink(ctx, 0, args, "mcp.set_site_bookmark_default_link", "site_bookmark", ip)

	case "delete_site_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		if !ok || bookmarkID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil {
			return nil, &mcpRPCError{Code: -32601, Message: "公共书签不存在"}
		}
		if cur.UserID != 0 {
			return nil, &mcpRPCError{Code: -32003, Message: "目标书签不属于公共收藏夹，请改用个人工具"}
		}
		if cur.IsLocked {
			return nil, &mcpRPCError{Code: -32003, Message: "该书签已锁定禁止删除，请先解锁"}
		}
		var materialized int64
		_ = s.store.WithWriteLock(func() error {
			res, _ := s.store.SQL.Exec(`UPDATE bookmarks SET source_id = NULL WHERE source_id = ?`, bookmarkID)
			if res != nil {
				materialized, _ = res.RowsAffected()
			}
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE bookmark_id = ?`, bookmarkID)
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_links WHERE bookmark_id = ?`, bookmarkID)
			_, e := s.store.SQL.Exec(`DELETE FROM bookmarks WHERE id = ?`, bookmarkID)
			return e
		})
		return map[string]any{"ok": true, "deleted_bookmark_id": bookmarkID, "materialized_soft_links": materialized}, nil

	case "rate_site_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		rating, ok2 := mcpInt64Arg(args, "rating")
		if !ok || !ok2 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 与 rating 为必填项"}
		}
		res, updated, _, rpcErr := s.mcpRateBookmarkAI(ctx, 0, bookmarkID, int(rating), mcpStringArg(args, "note"))
		if rpcErr != nil {
			return nil, rpcErr
		}
		if updated {
			s.writeAudit(&ctx.User.ID, ctx.User.Username, "mcp.rate_site_bookmark", "site_bookmark", fmt.Sprintf("%d", bookmarkID), fmt.Sprintf("AI Agent 通过 MCP 评分书签 #%d → %d★ (ai)", bookmarkID, rating), ip)
		}
		return res, nil

	case "batch_rate_site_bookmarks":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		rawItems, _ := args["items"].([]any)
		updatedCount := 0
		skippedManualCount := 0
		results := make([]map[string]any, 0, len(rawItems))
		for _, entry := range rawItems {
			obj, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			bid, _ := mcpInt64Arg(obj, "bookmark_id")
			rVal, _ := mcpInt64Arg(obj, "rating")
			note := mcpStringArg(obj, "note")
			out, upd, skp, rpcErr := s.mcpRateBookmarkAI(ctx, 0, bid, int(rVal), note)
			if rpcErr != nil {
				results = append(results, map[string]any{"bookmark_id": bid, "updated": false, "error": rpcErr.Message})
				continue
			}
			if upd {
				updatedCount++
			}
			if skp {
				skippedManualCount++
			}
			bmMap, _ := out["bookmark"].(map[string]any)
			results = append(results, map[string]any{
				"bookmark_id":   bid,
				"updated":       upd,
				"skipped":       skp,
				"reason":        out["reason"],
				"rating":        bmMap["rating"],
				"rating_source": bmMap["rating_source"],
			})
		}
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "mcp.batch_rate_site_bookmarks", "site_nav", "0", fmt.Sprintf("AI Agent 批量评分：更新 %d 条，跳过 %d 条人工精修条目", updatedCount, skippedManualCount), ip)
		return map[string]any{
			"updated_count":        updatedCount,
			"skipped_manual_count": skippedManualCount,
			"results":              results,
		}, nil

	case "pin_site_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		isPinned, hasPin := mcpOptBoolArg(args, "is_pinned")
		if !ok || !hasPin {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 与 is_pinned 为必填项"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil {
			return nil, &mcpRPCError{Code: -32601, Message: "公共书签不存在"}
		}
		if cur.UserID != 0 {
			return nil, &mcpRPCError{Code: -32003, Message: "目标书签不属于公共收藏夹"}
		}
		if cur.PinSource == "manual" {
			return map[string]any{
				"updated":     false,
				"skipped":     true,
				"reason":      "manual_pin_protected",
				"bookmark_id": cur.ID,
				"is_pinned":   cur.IsPinned,
				"pin_source":  cur.PinSource,
			}, nil
		}
		pinInt := 0
		if isPinned {
			pinInt = 1
		}
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE bookmarks SET is_pinned = ?, pin_source = 'ai', updated_at = ? WHERE id = ?`, pinInt, nowISO(), bookmarkID)
			return e
		})
		updated, _ := s.getRawBookmark(bookmarkID)
		if updated == nil {
			updated = cur
		}
		return map[string]any{
			"updated":     true,
			"skipped":     false,
			"reason":      nil,
			"bookmark_id": updated.ID,
			"is_pinned":   updated.IsPinned,
			"pin_source":  updated.PinSource,
		}, nil

	case "get_quality_summary":
		if e := mcpAssertAuthorized(ctx, toolName, "site:read", false); e != nil {
			return nil, e
		}
		bms := s.listBookmarks(0, false)
		dist := map[string]int{"0": 0, "1": 0, "2": 0, "3": 0, "4": 0, "5": 0}
		ratedCount, ratingSum, manualCnt, aiCnt, autoCnt, pinCnt, manualPinCnt := 0, 0, 0, 0, 0, 0, 0
		unrated := make([]map[string]any, 0)
		degraded := make([]map[string]any, 0)
		lowQuality := make([]map[string]any, 0)
		for _, b := range bms {
			r := b.Rating
			if r < 0 {
				r = 0
			}
			if r > 5 {
				r = 5
			}
			dist[strconv.Itoa(r)]++
			if r > 0 {
				ratedCount++
				ratingSum += r
			}
			switch b.RatingSource {
			case "manual":
				manualCnt++
			case "ai":
				aiCnt++
			case "auto":
				autoCnt++
			}
			if b.IsPinned {
				pinCnt++
				if b.PinSource == "manual" {
					manualPinCnt++
				}
			}
			if b.Rating == 0 || b.RatingSource == "none" {
				unrated = append(unrated, map[string]any{"id": b.ID, "title": b.Title, "url": b.URL, "health_status": b.HealthStatus, "click_count": b.ClickCount})
			}
			if b.HealthStatus == "degraded" {
				degraded = append(degraded, map[string]any{"id": b.ID, "title": b.Title, "health_status": b.HealthStatus, "health_error": b.HealthError, "links_count": len(b.Links)})
			}
			if b.HealthStatus == "unreachable" || (b.Rating > 0 && b.Rating <= 2) {
				lowQuality = append(lowQuality, map[string]any{"id": b.ID, "title": b.Title, "rating": b.Rating, "rating_source": b.RatingSource, "health_status": b.HealthStatus})
			}
		}
		avg := 0.0
		if ratedCount > 0 {
			avg = float64(int(float64(ratingSum)/float64(ratedCount)*10+0.5)) / 10
		}
		return map[string]any{
			"summary": map[string]any{
				"total":               len(bms),
				"rated_count":         ratedCount,
				"unrated_count":       len(bms) - ratedCount,
				"manual_count":        manualCnt,
				"ai_count":            aiCnt,
				"auto_count":          autoCnt,
				"pinned_count":        pinCnt,
				"manual_pinned_count": manualPinCnt,
				"avg_rating":          avg,
				"distribution":        dist,
			},
			"unrated":     unrated,
			"degraded":    degraded,
			"low_quality": lowQuality,
		}, nil

	// ============== PERSONAL COLLECTION & MULTI-DESKTOP ==============
	case "list_my_groups":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:read", false); e != nil {
			return nil, e
		}
		return s.listGroups(ctx.User.ID), nil

	case "create_my_group":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpCreateGroup(ctx, ctx.User.ID, args, "mcp.create_my_group", "personal_group", ip)

	case "update_my_group":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpUpdateGroup(ctx.User.ID, args, "分组不存在", "仅允许操作当前 Token 所属用户的个人分组")

	case "delete_my_group":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpDeleteGroup(ctx.User.ID, args, "分组不存在", "仅允许操作当前 Token 所属用户的个人分组")

	case "list_my_bookmarks", "list_personal_bookmarks":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:read", false); e != nil {
			return nil, e
		}
		q := strings.ToLower(strings.TrimSpace(mcpStringArg(args, "query")))
		groupID, hasGroup := mcpInt64Arg(args, "group_id")
		visibility := strings.TrimSpace(mcpStringArg(args, "visibility"))
		if visibility == "" {
			visibility = "all"
		}
		out := make([]ResolvedBookmark, 0)
		for _, b := range s.listBookmarks(ctx.User.ID, false) {
			if !mcpMatchesQuery(b, q) {
				continue
			}
			if hasGroup && !mcpContainsInt64(b.GroupIDs, groupID) {
				continue
			}
			if visibility == "public" && !b.IsPublic {
				continue
			}
			if visibility == "private" && b.IsPublic {
				continue
			}
			out = append(out, b)
		}
		return out, nil

	case "create_my_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpCreateBookmark(ctx, ctx.User.ID, args, "mcp.create_my_bookmark", "personal_bookmark", ip)

	case "update_my_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpUpdateBookmark(ctx.User.ID, args, "书签不存在", "仅允许操作当前 Token 所属用户的个人书签")

	case "set_my_bookmark_default_link":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		return s.mcpSetDefaultLink(ctx, ctx.User.ID, args, "mcp.set_my_bookmark_default_link", "personal_bookmark", ip)

	case "delete_my_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		if !ok || bookmarkID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil {
			return nil, &mcpRPCError{Code: -32601, Message: "书签不存在"}
		}
		if cur.UserID != ctx.User.ID {
			return nil, &mcpRPCError{Code: -32003, Message: "仅允许操作当前 Token 所属用户的个人书签"}
		}
		if cur.IsLocked {
			return nil, &mcpRPCError{Code: -32003, Message: "该书签已锁定禁止删除，请先解锁"}
		}
		_ = s.store.WithWriteLock(func() error {
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_groups WHERE bookmark_id = ?`, bookmarkID)
			_, _ = s.store.SQL.Exec(`DELETE FROM bookmark_links WHERE bookmark_id = ?`, bookmarkID)
			_, e := s.store.SQL.Exec(`DELETE FROM bookmarks WHERE id = ?`, bookmarkID)
			return e
		})
		return map[string]any{"ok": true, "deleted_bookmark_id": bookmarkID}, nil

	case "rate_my_bookmark":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		rating, ok2 := mcpInt64Arg(args, "rating")
		if !ok || !ok2 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 与 rating 为必填项"}
		}
		res, _, _, rpcErr := s.mcpRateBookmarkAI(ctx, ctx.User.ID, bookmarkID, int(rating), mcpStringArg(args, "note"))
		return res, rpcErr

	case "list_my_desktops":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:read", false); e != nil {
			return nil, e
		}
		desktops := s.ensureDefaultDesktop(ctx.User.ID)
		includeCards := mcpBoolArg(args, "include_cards", true)
		if !includeCards {
			return map[string]any{"desktops": desktops}, nil
		}
		allCards := s.listDashboardItems(ctx.User.ID)
		out := make([]map[string]any, 0, len(desktops))
		for _, d := range desktops {
			cards := make([]DashboardItem, 0)
			for _, c := range allCards {
				if c.DesktopID == d.ID {
					cards = append(cards, c)
				}
			}
			out = append(out, map[string]any{
				"id":         d.ID,
				"user_id":    d.UserID,
				"name":       d.Name,
				"sort_order": d.SortOrder,
				"is_default": d.IsDefault,
				"item_count": d.ItemCount,
				"created_at": d.CreatedAt,
				"updated_at": d.UpdatedAt,
				"cards":      cards,
			})
		}
		return map[string]any{"desktops": out}, nil

	case "create_my_desktop":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		name := strings.TrimSpace(mcpStringArg(args, "name"))
		if name == "" || len([]rune(name)) > 32 {
			return nil, &mcpRPCError{Code: -32602, Message: "桌面名称需为 1-32 个字符"}
		}
		existing := s.ensureDefaultDesktop(ctx.User.ID)
		if len(existing) >= 12 {
			return nil, &mcpRPCError{Code: -32000, Message: "最多可创建 12 个自定义桌面"}
		}
		isDef := mcpBoolArg(args, "is_default", false)
		now := nowISO()
		var newID int64
		err := s.store.WithWriteLock(func() error {
			if isDef {
				_, _ = s.store.SQL.Exec(`UPDATE dashboard_desktops SET is_default = 0 WHERE user_id = ?`, ctx.User.ID)
			}
			defInt := 0
			if isDef {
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
			return nil, &mcpRPCError{Code: -32000, Message: "创建桌面失败: " + err.Error()}
		}
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "mcp.create_my_desktop", "dashboard_desktop", fmt.Sprintf("%d", newID), "通过个人 Token MCP 创建个人桌面「"+name+"」", ip)
		for _, d := range s.listDesktopsRaw(ctx.User.ID) {
			if d.ID == newID {
				return d, nil
			}
		}
		return DashboardDesktop{ID: newID, UserID: ctx.User.ID, Name: name, IsDefault: isDef}, nil

	case "add_desktop_card":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		links := mcpParseLinks(args["links"])
		rawURL := strings.TrimSpace(mcpStringArg(args, "url"))
		if rawURL == "" && len(links) > 0 {
			for _, l := range links {
				if l.IsDefault && isValidHTTPURL(l.URL) {
					rawURL = strings.TrimSpace(l.URL)
					break
				}
			}
			if rawURL == "" {
				rawURL = strings.TrimSpace(links[0].URL)
			}
		}
		if !isValidHTTPURL(rawURL) {
			return nil, &mcpRPCError{Code: -32602, Message: "必须提供有效的 http/https URL（url 或 links）"}
		}
		title := strings.TrimSpace(mcpStringArg(args, "title"))
		if title == "" {
			if u, err := url.Parse(rawURL); err == nil && u.Hostname() != "" {
				title = u.Hostname()
			} else {
				title = rawURL
			}
		}
		desktops := s.ensureDefaultDesktop(ctx.User.ID)
		desktopID := desktops[0].ID
		if reqDeskID, hasDesk := mcpInt64Arg(args, "desktop_id"); hasDesk && reqDeskID > 0 {
			for _, d := range desktops {
				if d.ID == reqDeskID {
					desktopID = d.ID
					break
				}
			}
		}
		tileStyle := strings.TrimSpace(mcpStringArg(args, "tile_style"))
		if tileStyle == "" {
			tileStyle = "auto"
		}
		subtitle := strings.TrimSpace(mcpStringArg(args, "subtitle"))
		iconURL, iconErr := resolveIconInput(mcpStringArg(args, "icon_url"), mcpStringArg(args, "icon_svg"), title)
		if iconErr != nil {
			return nil, &mcpRPCError{Code: -32602, Message: iconErr.Error()}
		}
		now := nowISO()
		var newID int64
		err := s.store.WithWriteLock(func() error {
			res, e := s.store.SQL.Exec(
				`INSERT INTO dashboard_items (desktop_id, user_id, title, url, canonical_url, subtitle, icon_url, tile_style, open_in_new_tab, sort_order, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 999, ?, ?)`,
				desktopID, ctx.User.ID, title, rawURL, canonicalizeURL(rawURL), subtitle, iconURL, tileStyle, now, now,
			)
			if e != nil {
				return e
			}
			newID, _ = res.LastInsertId()
			return s.syncDashboardItemLinks(newID, rawURL, links)
		})
		if err != nil {
			return nil, &mcpRPCError{Code: -32000, Message: "添加桌面卡片失败: " + err.Error()}
		}
		for _, it := range s.listDashboardItems(ctx.User.ID) {
			if it.ID == newID {
				return it, nil
			}
		}
		return DashboardItem{ID: newID, UserID: ctx.User.ID, DesktopID: desktopID, Title: title, URL: rawURL}, nil

	case "set_site_bookmark_icon":
		if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		if !ok || bookmarkID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil || cur.UserID != 0 {
			return nil, &mcpRPCError{Code: -32601, Message: "公共书签不存在"}
		}
		safeURI, iconErr := resolveIconInput(mcpStringArg(args, "icon_url"), mcpStringArg(args, "icon_svg"), "")
		if iconErr != nil || safeURI == "" {
			msg := "请提供有效的 icon_svg 或 icon_url"
			if iconErr != nil {
				msg = iconErr.Error()
			}
			return nil, &mcpRPCError{Code: -32602, Message: msg}
		}
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE bookmarks SET icon_url = ?, updated_at = ? WHERE id = ?`, safeURI, nowISO(), bookmarkID)
			return e
		})
		updated, _ := s.getRawBookmark(bookmarkID)
		s.writeAudit(&ctx.User.ID, ctx.User.Username, "mcp.set_site_bookmark_icon", "site_bookmark", fmt.Sprintf("%d", bookmarkID), "MCP 更新公共书签自定义 SVG 图标", ip)
		return map[string]any{"ok": true, "bookmark": updated}, nil

	case "set_my_bookmark_icon":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		if !ok || bookmarkID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil || cur.UserID != ctx.User.ID {
			return nil, &mcpRPCError{Code: -32601, Message: "个人书签不存在或无权操作"}
		}
		safeURI, iconErr := resolveIconInput(mcpStringArg(args, "icon_url"), mcpStringArg(args, "icon_svg"), "")
		if iconErr != nil || safeURI == "" {
			msg := "请提供有效的 icon_svg 或 icon_url"
			if iconErr != nil {
				msg = iconErr.Error()
			}
			return nil, &mcpRPCError{Code: -32602, Message: msg}
		}
		_ = s.store.WithWriteLock(func() error {
			_, e := s.store.SQL.Exec(`UPDATE bookmarks SET icon_url = ?, updated_at = ? WHERE id = ?`, safeURI, nowISO(), bookmarkID)
			return e
		})
		updated, _ := s.getRawBookmark(bookmarkID)
		return map[string]any{"ok": true, "bookmark": updated}, nil

	case "set_desktop_card_icon":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
			return nil, e
		}
		itemID, ok := mcpInt64Arg(args, "item_id")
		if !ok || itemID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "item_id 参数无效"}
		}
		safeURI, iconErr := resolveIconInput(mcpStringArg(args, "icon_url"), mcpStringArg(args, "icon_svg"), "")
		if iconErr != nil || safeURI == "" {
			msg := "请提供有效的 icon_svg 或 icon_url"
			if iconErr != nil {
				msg = iconErr.Error()
			}
			return nil, &mcpRPCError{Code: -32602, Message: msg}
		}
		var affected int64
		_ = s.store.WithWriteLock(func() error {
			res, e := s.store.SQL.Exec(`UPDATE dashboard_items SET icon_url = ?, updated_at = ? WHERE id = ? AND user_id = ?`, safeURI, nowISO(), itemID, ctx.User.ID)
			if res != nil {
				affected, _ = res.RowsAffected()
			}
			return e
		})
		if affected == 0 {
			return nil, &mcpRPCError{Code: -32601, Message: "桌面卡片不存在或无权操作"}
		}
		for _, it := range s.listDashboardItems(ctx.User.ID) {
			if it.ID == itemID {
				return map[string]any{"ok": true, "item": it}, nil
			}
		}
		return map[string]any{"ok": true, "item_id": itemID}, nil

	case "batch_set_bookmark_icons":
		scope := strings.TrimSpace(mcpStringArg(args, "scope"))
		expectedUID := ctx.User.ID
		if scope == "site" {
			if e := mcpAssertAuthorized(ctx, toolName, "site:write", true); e != nil {
				return nil, e
			}
			expectedUID = 0
		} else {
			if e := mcpAssertAuthorized(ctx, toolName, "personal:write", false); e != nil {
				return nil, e
			}
		}
		rawItems, _ := args["items"].([]any)
		updatedCount := 0
		failedCount := 0
		results := make([]map[string]any, 0, len(rawItems))
		for _, entry := range rawItems {
			obj, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			bid, _ := mcpInt64Arg(obj, "bookmark_id")
			cur, err := s.getRawBookmark(bid)
			if err != nil || cur.UserID != expectedUID {
				failedCount++
				results = append(results, map[string]any{"bookmark_id": bid, "updated": false, "error": "书签不存在或无权操作"})
				continue
			}
			safeURI, iconErr := resolveIconInput(mcpStringArg(obj, "icon_url"), mcpStringArg(obj, "icon_svg"), "")
			if iconErr != nil || safeURI == "" {
				failedCount++
				msg := "缺少有效图标"
				if iconErr != nil {
					msg = iconErr.Error()
				}
				results = append(results, map[string]any{"bookmark_id": bid, "updated": false, "error": msg})
				continue
			}
			_ = s.store.WithWriteLock(func() error {
				_, e := s.store.SQL.Exec(`UPDATE bookmarks SET icon_url = ?, updated_at = ? WHERE id = ?`, safeURI, nowISO(), bid)
				return e
			})
			updatedCount++
			results = append(results, map[string]any{"bookmark_id": bid, "updated": true})
		}
		return map[string]any{"updated_count": updatedCount, "failed_count": failedCount, "results": results}, nil

	case "list_bookmarks_for_icon_curation":
		scope := strings.TrimSpace(mcpStringArg(args, "scope"))
		targetUID := ctx.User.ID
		if scope == "site" {
			if e := mcpAssertAuthorized(ctx, toolName, "site:read", false); e != nil {
				return nil, e
			}
			targetUID = 0
		} else {
			if e := mcpAssertAuthorized(ctx, toolName, "personal:read", false); e != nil {
				return nil, e
			}
		}
		onlyMissing := mcpBoolArg(args, "only_missing_custom", true)
		out := make([]map[string]any, 0)
		for _, b := range s.listBookmarks(targetUID, false) {
			isDefault := b.IconURL == "" || strings.HasPrefix(b.IconURL, "data:image/svg+xml;base64,")
			if onlyMissing && !isDefault {
				continue
			}
			out = append(out, map[string]any{
				"id":          b.ID,
				"title":       b.Title,
				"url":         b.URL,
				"description": b.Description,
				"icon_url":    b.IconURL,
			})
		}
		return map[string]any{"scope": scope, "count": len(out), "bookmarks": out}, nil

	case "search_bookmarks":
		if e := mcpAssertAuthorized(ctx, toolName, "personal:read", false); e != nil {
			return nil, e
		}
		q := strings.ToLower(strings.TrimSpace(mcpStringArg(args, "query")))
		includeSite := mcpBoolArg(args, "include_site", true)
		mine := make([]ResolvedBookmark, 0)
		for _, b := range s.listBookmarks(ctx.User.ID, false) {
			if mcpMatchesQuery(b, q) {
				mine = append(mine, b)
			}
		}
		site := make([]ResolvedBookmark, 0)
		if includeSite {
			for _, b := range s.listBookmarks(0, false) {
				if mcpMatchesQuery(b, q) {
					site = append(site, b)
				}
			}
		}
		return map[string]any{"query": q, "personal": mine, "public_site": site}, nil

	// ============== SHARED UTILITY ==============
	case "probe_link_health":
		if e := mcpAssertAuthorized(ctx, toolName, "mcp", false); e != nil {
			return nil, e
		}
		rawURL := strings.TrimSpace(mcpStringArg(args, "url"))
		allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
		return probe.Check(reqCtx, rawURL, allowLan), nil

	case "probe_bookmark_endpoints":
		if e := mcpAssertAuthorized(ctx, toolName, "mcp", false); e != nil {
			return nil, e
		}
		bookmarkID, ok := mcpInt64Arg(args, "bookmark_id")
		if !ok || bookmarkID <= 0 {
			return nil, &mcpRPCError{Code: -32602, Message: "bookmark_id 参数无效"}
		}
		cur, err := s.getRawBookmark(bookmarkID)
		if err != nil {
			return nil, &mcpRPCError{Code: -32601, Message: "书签不存在"}
		}
		isAdmin := ctx.User.Role == "owner" || ctx.User.Role == "admin"
		if cur.UserID != 0 && cur.UserID != ctx.User.ID && !cur.IsPublic && !isAdmin {
			return nil, &mcpRPCError{Code: -32003, Message: "无权探测其他用户的私有书签"}
		}
		targetID := cur.ID
		if cur.SourceID != nil {
			targetID = *cur.SourceID
		}
		links := s.listBookmarkLinks(targetID, cur.URL)
		filterLinkID, hasLinkID := mcpInt64Arg(args, "link_id")
		inputs := make([]probe.EndpointCheckInput, 0, len(links))
		for _, l := range links {
			if hasLinkID && l.ID != filterLinkID {
				continue
			}
			inputs = append(inputs, probe.EndpointCheckInput{
				ID:              l.ID,
				URL:             l.URL,
				Label:           l.Label,
				IsDefault:       l.IsDefault,
				SkipHealthCheck: l.SkipHealthCheck,
			})
		}
		allowLan := s.getSiteSettings().AllowLanProbe || s.cfg.AllowLanProbe
		results, agg := probe.CheckEndpoints(reqCtx, inputs, allowLan)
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
			if !hasLinkID {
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
			}
			return nil
		})
		updated, _ := s.getRawBookmark(bookmarkID)
		return map[string]any{"bookmark": updated, "results": results, "aggregate": agg}, nil

	default:
		return nil, &mcpRPCError{Code: -32601, Message: "Unknown tool: " + toolName}
	}
}
