export type UserRole = 'owner' | 'admin' | 'user';
export type UserTier = 'free' | 'pro' | 'enterprise';
export type ScopeType = 'mine' | 'site';
export type HomepageTemplate = 'desktop' | 'command' | 'bento' | 'directory' | 'compact';
export type Locale = 'zh-CN' | 'en-US' | 'ja-JP';
export type HealthStatus = 'unknown' | 'ok' | 'degraded' | 'unreachable';
export type EndpointHealthStatus = 'unknown' | 'ok' | 'unreachable' | 'skipped';
export type EndpointIconKey =
  | 'number'
  | 'home'
  | 'globe'
  | 'cloud'
  | 'server'
  | 'shield'
  | 'terminal'
  | 'book'
  | 'git'
  | 'database'
  | 'link';
export type RatingSource = 'none' | 'auto' | 'ai' | 'manual';
export type PinSource = 'none' | 'auto' | 'ai' | 'manual';
export type BookmarkSortMode = 'quality' | 'rating' | 'clicks' | 'manual' | 'recent';

export interface BookmarkEndpoint {
  id: number;
  bookmark_id: number;
  url: string;
  canonical_url: string;
  label: string;
  note: string;
  icon: EndpointIconKey;
  is_default: boolean;
  sort_order: number;
  skip_health_check: boolean;
  health_status: EndpointHealthStatus;
  health_code: number | null;
  health_error: string | null;
  latency_ms: number | null;
  last_checked_at: string | null;
  click_count: number;
}

export interface BookmarkEndpointInput {
  id?: number;
  url: string;
  label?: string;
  note?: string;
  icon?: EndpointIconKey;
  is_default?: boolean;
  skip_health_check?: boolean;
}

export interface DashboardItemEndpoint {
  id: number;
  url: string;
  label: string;
  note: string;
  icon: EndpointIconKey;
  is_default: boolean;
  sort_order: number;
  health_status?: EndpointHealthStatus;
  health_code?: number | null;
  latency_ms?: number | null;
  bookmark_link_id?: number;
}

export type DashboardTileStyle =
  | 'auto'
  | 'dark'
  | 'light'
  | 'glass'
  | 'ocean'
  | 'emerald'
  | 'amber'
  | 'violet';

export type DashboardCardPalette =
  | 'auto'
  | 'frosted_glass'
  | 'midnight_slate'
  | 'porcelain_mist'
  | 'aurora_tint'
  | 'warm_sand';

export type WallpaperPreset =
  | 'system_theme'
  | 'starlit_ocean'
  | 'alpine_dusk'
  | 'nordic_mist'
  | 'obsidian_carbon'
  | 'daylight_paper'
  | 'custom';

export interface DashboardDesktop {
  id: number;
  user_id: number;
  name: string;
  sort_order: number;
  is_default: boolean;
  is_locked?: boolean;
  item_count: number;
  created_at: string;
  updated_at: string;
}

export interface DashboardItem {
  id: number;
  user_id: number;
  desktop_id: number;
  bookmark_id: number | null;
  title: string;
  url: string;
  subtitle: string;
  icon_url: string;
  tile_style: DashboardTileStyle;
  sort_order: number;
  open_in_new_tab: boolean;
  is_locked?: boolean;
  links?: DashboardItemEndpoint[];
  health_status?: HealthStatus;
  created_at: string;
  updated_at: string;
}

export interface DashboardSettings {
  wallpaper_preset: WallpaperPreset;
  wallpaper_url: string;
  wallpaper_dim: number;
  wallpaper_blur: number;
  card_palette: DashboardCardPalette;
  columns: number;
  show_search: boolean;
  show_clock: boolean;
  card_density: 'comfortable' | 'compact';
  shortcuts_json?: string;
}

export interface DashboardResponse {
  desktops: DashboardDesktop[];
  active_desktop_id: number;
  items: DashboardItem[];
  settings: DashboardSettings;
  is_default: boolean;
  read_only: boolean;
}

export interface CustomDomainInfo {
  id: number;
  domain: string;
  status: 'pending' | 'verified';
  verification_token: string;
  txt_host: string;
  txt_value: string;
  cname_host: string;
  cname_target: string;
  verified_at: string | null;
  last_checked_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface SessionDeviceInfo {
  id: string;
  device_name: string;
  device_note: string;
  ip: string;
  remember_device: boolean;
  is_permanent: boolean;
  is_current: boolean;
  created_at: string;
  last_seen_at: string;
  expires_at: string | null;
}

export interface AdminSessionDeviceInfo extends SessionDeviceInfo {
  user_id: number;
  username: string;
  display_name: string;
}

export interface QualitySummary {
  total: number;
  rated_count: number;
  unrated_count: number;
  manual_count: number;
  ai_count: number;
  auto_count: number;
  pinned_count: number;
  manual_pinned_count: number;
  avg_rating: number;
  distribution: Record<0 | 1 | 2 | 3 | 4 | 5, number>;
}

export interface QualityOverviewResponse {
  summary: QualitySummary;
  bookmarks: ResolvedBookmark[];
  groups: ResolvedGroup[];
  ai_configured: boolean;
}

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

export interface OAuthIdentityInfo {
  id: number;
  provider: string;
  provider_sub: string;
  email: string;
  linked_at: string;
}

export interface PublicUser {
  id: number;
  username: string;
  email: string;
  display_name: string;
  role: UserRole;
  tier: UserTier;
  is_active: boolean;
  email_verified?: boolean;
  default_scope: ScopeType;
  search_include_site: boolean;
  homepage_template: HomepageTemplate;
  default_focus_mode?: boolean;
  theme: 'light' | 'dark' | 'system';
  locale: Locale;
  oauth_provider: string | null;
  has_local_password?: boolean;
  oauth_identities?: OAuthIdentityInfo[];
  custom_domain?: string | null;
  custom_domain_verified?: boolean;
  created_at: string;
  usage?: {
    bookmarks: number;
    groups: number;
    api_tokens: number;
  };
  limits?: TierQuota;
}

export interface OAuthConfigCheckItem {
  id: 'issuer' | 'client_id' | 'client_secret' | 'redirect_uri' | 'discovery' | 'jwks' | 'authorize_probe';
  label: string;
  ok: boolean;
  detail: string;
}

export interface SiteInfo {
  site_name: string;
  site_tagline: string;
  registration_enabled: boolean;
  email_verification_required: boolean;
  smtp_configured?: boolean;
  remember_login_days: number; // default 30, 0 = permanent
  turnstile_enabled: boolean;
  turnstile_site_key: string;
  initialized: boolean;
  wimotek_configured: boolean;
  wimotek_env_ready?: boolean;
  wimotek_oauth_enabled?: boolean;
  oauth_linked?: boolean;
  wimotek_issuer?: string;
  wimotek_redirect_uri: string;
  oauth_allow_registration?: boolean;
}

export interface SiteSettings {
  site_name: string;
  site_tagline: string;
  issuer_url: string;
  registration_enabled: boolean;
  email_verification_required: boolean;
  free_user_limit: number;
  remember_login_days: number; // default 30, 0 = permanent
  allow_lan_probe: boolean;
  audit_retention_days: number;
  audit_max_rows: number;
  backup_retention_count: number;
  turnstile_enabled: boolean;
  turnstile_site_key: string;
  turnstile_secret_key_configured?: boolean;
  turnstile_secret_key_source?: 'db' | 'env' | 'none';
  db_driver: 'sqlite3' | 'mysql';
  cache_driver: 'sql' | 'redis';
  redis_url: string;
  redis_host: string;
  redis_port: number;
  redis_db: number;
  redis_username: string;
  redis_tls: boolean;
  redis_key_prefix: string;
  redis_default_ttl: number;
  redis_password_configured?: boolean;
  redis_password_source?: 'db' | 'env' | 'none';
  sql_cache_entries?: number;
  smtp_enabled: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: 'tls' | 'starttls' | 'none';
  smtp_user: string;
  smtp_from_email: string;
  smtp_from_name: string;
  smtp_pass_configured?: boolean;
  smtp_pass_source?: 'db' | 'env' | 'none';
  smtp_ready?: boolean;
  wimotek_oauth_enabled: boolean;
  wimotek_issuer: string;
  oauth_issuer: string;
  oauth_client_id: string;
  oauth_redirect_uri: string;
  oauth_allow_registration: boolean;
  oauth_linked: boolean;
  oauth_credentials_ready?: boolean;
  oauth_client_secret_configured?: boolean;
  oauth_client_secret_source?: 'db' | 'env' | 'none';
  wimotek_env_ready?: boolean;
  wimotek_redirect_uri?: string;
  wimotek_client_id_configured?: boolean;
  wimotek_client_secret_configured?: boolean;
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
  is_locked?: boolean;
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
  is_locked?: boolean;
  pin_source: PinSource;
  rating: number;
  rating_source: RatingSource;
  rating_note: string;
  rated_at: string | null;
  rated_by: string | null;
  rating_inherited?: boolean;
  sort_order: number;
  health_status: HealthStatus;
  health_code: number | null;
  health_error: string | null;
  last_checked_at: string | null;
  click_count: number;
  group_ids: number[];
  links?: BookmarkEndpoint[];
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

export type DropMountDriver = 'local' | 's3' | 'webdav';
export type DropItemKind = 'text' | 'file';
export type DropTextFormat = 'plain' | 'rich_html';

export interface DropMountInfo {
  id: number;
  name: string;
  driver: DropMountDriver;
  mount_path: string;
  endpoint: string;
  bucket: string;
  region: string;
  access_key_masked: string;
  user_dir_template: string;
  is_default: boolean;
  enabled: boolean;
  max_storage_mb: number;
  note: string;
  item_count?: number;
  used_bytes?: number;
  created_at: string;
  updated_at: string;
}

export interface DropTierPolicy {
  daily_limit: number;
  max_active_items: number;
  max_file_mb: number;
  max_total_mb: number;
  default_retention_hours: number;
  max_retention_hours: number;
  allow_public_share: boolean;
}

export interface DropGuestPolicy {
  enabled: boolean;
  allow_file_upload: boolean;
  daily_limit_per_ip: number;
  max_active_per_ip: number;
  max_file_mb: number;
  max_total_mb_per_ip: number;
  default_retention_hours: number;
  max_retention_hours: number;
  global_max_items: number;
  global_max_storage_mb: number;
}

export interface DropGlobalPolicy {
  enabled: boolean;
  cleanup_enabled: boolean;
  cleanup_schedule: string;
  allow_anonymous_share_view: boolean;
  blocked_extensions: string[];
  blocked_mimes: string[];
  password_max_attempts: number;
  password_lockout_minutes: number;
  chunk_size_kb: number;
  guest: DropGuestPolicy;
  tiers: {
    free: DropTierPolicy;
    pro: DropTierPolicy;
    enterprise: DropTierPolicy;
  };
}

export interface PublicDropItem {
  id: number;
  user_id: number;
  username: string;
  is_guest?: boolean;
  mount_id: number;
  mount_name: string;
  mount_driver: DropMountDriver;
  share_code: string;
  pickup_code: string;
  kind: DropItemKind;
  title: string;
  text_format: DropTextFormat;
  text_preview: string;
  text_content?: string;
  html_content?: string;
  original_filename: string;
  virtual_path: string;
  mime_type: string;
  size_bytes: number;
  is_public: boolean;
  has_password: boolean;
  burn_after_read: boolean;
  max_downloads: number;
  download_count: number;
  view_count: number;
  expires_at: string | null;
  is_expired: boolean;
  created_at: string;
  updated_at: string;
}

export interface DropSummaryPayload {
  enabled: boolean;
  is_guest?: boolean;
  guest_enabled?: boolean;
  allow_file_upload?: boolean;
  guest_token?: string;
  active_mount: DropMountInfo | null;
  mounts: DropMountInfo[];
  user_dir: string;
  limits: DropTierPolicy;
  global_pool?: {
    used_items: number;
    max_items: number;
    used_bytes: number;
    max_bytes: number;
  };
  policy_hints: {
    blocked_extensions: string[];
    chunk_size_kb: number;
    password_max_attempts: number;
    password_lockout_minutes: number;
  };
  usage: {
    today_count: number;
    active_count: number;
    total_bytes: number;
  };
  items: PublicDropItem[];
}

export interface DropShareLookup {
  code: string;
  pickup_code: string;
  kind: DropItemKind;
  title: string;
  owner_username: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  has_password: boolean;
  burn_after_read: boolean;
  requires_burn_confirm?: boolean;
  burned?: boolean;
  unlocked: boolean;
  text_format?: DropTextFormat;
  text_content?: string;
  html_content?: string;
  download_count: number;
  max_downloads: number;
  view_count: number;
  expires_at: string | null;
  created_at: string;
  access_token?: string;
}

export interface DropUploadInitResponse {
  upload_id: string;
  chunk_size: number;
  total_chunks: number;
  uploaded_chunks: number[];
  direct_mode: 'local_chunked' | 's3_presigned_sim' | 'webdav_chunked_sim';
  presigned_endpoint?: string;
  mount_name: string;
  target_virtual_path: string;
  expires_at: string;
}

export interface DropAdminOverview {
  policy: DropGlobalPolicy;
  mounts: DropMountInfo[];
  cron: CronJobItem | null;
  stats: {
    total_items: number;
    expired_items: number;
    total_bytes: number;
    guest_items?: number;
    guest_bytes?: number;
    active_mounts: number;
    active_lockouts: number;
    checked_at: string;
  };
  items: PublicDropItem[];
}

