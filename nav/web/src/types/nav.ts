export type UserRole = 'owner' | 'admin' | 'user';
export type UserTier = 'free' | 'pro' | 'enterprise';
export type ScopeType = 'mine' | 'site';
export type HomepageTemplate = 'command' | 'bento' | 'directory' | 'compact';
export type Locale = 'zh-CN' | 'en-US' | 'ja-JP';
export type HealthStatus = 'unknown' | 'ok' | 'unreachable';

export interface TierQuota {
  bookmarks: number;
  groups: number;
  api_tokens: number;
}

export interface PlanQuotas {
  free: TierQuota;
  pro: TierQuota;
  enterprise: TierQuota;
}

export interface PublicUser {
  id: number;
  username: string;
  email: string;
  display_name: string;
  role: UserRole;
  tier: UserTier;
  is_active: boolean;
  default_scope: ScopeType;
  search_include_site: boolean;
  homepage_template: HomepageTemplate;
  theme: 'light' | 'dark' | 'system';
  locale: Locale;
  oauth_provider: string | null;
  created_at: string;
  usage?: {
    bookmarks: number;
    groups: number;
    api_tokens: number;
  };
  limits?: TierQuota;
}

export interface SiteInfo {
  site_name: string;
  site_tagline: string;
  registration_enabled: boolean;
  turnstile_enabled: boolean;
  turnstile_site_key: string;
  initialized: boolean;
  wimotek_configured: boolean;
  wimotek_redirect_uri: string;
}

export interface SiteSettings {
  site_name: string;
  site_tagline: string;
  issuer_url: string;
  registration_enabled: boolean;
  free_user_limit: number;
  allow_lan_probe: boolean;
  audit_retention_days: number;
  audit_max_rows: number;
  backup_retention_count: number;
  turnstile_enabled: boolean;
  turnstile_site_key: string;
  db_driver: 'sqlite3' | 'mysql';
  cache_driver: 'sql' | 'redis';
  redis_url: string;
  initialized: boolean;
  quotas: PlanQuotas;
}

export interface ResolvedGroup {
  id: number;
  user_id: number;
  parent_id: number | null;
  name: string;
  icon: string;
  description: string;
  sort_order: number;
  source_group_id: number | null;
  alias_name: string | null;
  effective_name: string;
  effective_icon: string;
  is_mounted: boolean;
  is_virtual?: boolean;
  mounted_from_label?: string | null;
}

export interface ResolvedBookmark {
  id: number;
  user_id: number;
  source_id: number | null;
  is_soft_link: boolean;
  is_projected?: boolean;
  projected_from_group_id?: number | null;
  title: string;
  url: string;
  canonical_url: string;
  description: string;
  icon_url: string;
  is_public: boolean;
  is_pinned: boolean;
  sort_order: number;
  health_status: HealthStatus;
  health_code: number | null;
  health_error: string | null;
  last_checked_at: string | null;
  click_count: number;
  group_ids: number[];
  created_at: string;
  updated_at: string;
}

export interface ApiTokenInfo {
  id: number;
  name: string;
  token_prefix: string;
  scopes: string;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface AuditLogItem {
  id: number;
  actor_id: number | null;
  actor_username: string;
  action: string;
  target_type: string;
  target_id: string;
  detail: string;
  ip: string;
  region: string;
  created_at: string;
}

export interface CronJobItem {
  id: string;
  name: string;
  schedule: string;
  enabled: number;
  last_run_at: string | null;
  last_status: string;
  last_summary: string;
}

export interface WebhookItem {
  id: number;
  name: string;
  url: string;
  events: string;
  secret: string;
  enabled: number;
  last_status: number | null;
  last_triggered_at: string | null;
  created_at: string;
}

export interface AnalyticsData {
  summary: {
    total_clicks: number;
    total_bookmarks: number;
    unreachable_count: number;
    active_users: number;
  };
  by_region: Array<{ country: string; region: string; count: number }>;
  by_referrer: Array<{ referrer: string; count: number }>;
  top_bookmarks: Array<{
    id: number;
    title: string;
    url: string;
    click_count: number;
    health_status: HealthStatus;
    user_id: number;
  }>;
  recent_clicks: Array<{
    id: number;
    bookmark_title: string;
    country: string;
    region: string;
    referrer: string;
    created_at: string;
  }>;
}
