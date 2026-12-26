#!/usr/bin/env bash
set -euo pipefail
umask 022

# ==============================================================================
# 项目配置区（复用到其他项目如 wimotek/url 时，通常只需修改这一段）
# 所有变量均支持通过环境变量外部覆盖，例如：
#   APP_NAME=url GITHUB_REPO=wimotek/url bash install.sh
# ==============================================================================
APP_NAME="${APP_NAME:-nav}"
GITHUB_REPO="${GITHUB_REPO:-wimotek/nav}"
APP_DESC="${APP_DESC:-${APP_NAME} service (${GITHUB_REPO})}"

# 目录与运行用户
INSTALL_DIR="${INSTALL_DIR:-/usr/local/bin}"
CONFIG_DIR="${CONFIG_DIR:-/etc/${APP_NAME}}"
DATA_DIR="${DATA_DIR:-/opt/${APP_NAME}}"
LOG_DIR="${LOG_DIR:-/var/log/${APP_NAME}}"
RUN_USER="${RUN_USER:-root}"                # 非 root 时自动创建无登录权限系统用户（nav 以 root 启动读取证书后会自动降权至 PUID:PGID）

# 启动、日志与健康检查
DEFAULT_ARGS="${DEFAULT_ARGS:-}"            # 二进制默认启动参数，如 "--config /etc/app/config.yaml"
LOG_MODE="${LOG_MODE:-journal}"             # journal（推荐，systemd 自动轮转） | file（写入 LOG_DIR + logrotate）
BINARY_NAME="${BINARY_NAME:-${APP_NAME}}"   # 压缩包内的目标可执行文件名（默认与 APP_NAME 相同）
ASSET_PATTERN="${ASSET_PATTERN:-}"          # 可选：自定义 asset 文件名正则，留空则自动按 OS/Arch 匹配
HEALTHCHECK_CMD="${HEALTHCHECK_CMD:-}"      # 可选：升级后执行的健康检查命令（留空时，nav 自动使用 --healthcheck）
HEALTHCHECK_RETRIES="${HEALTHCHECK_RETRIES:-15}"
MIN_FREE_DISK_MB="${MIN_FREE_DISK_MB:-100}"

# 默认环境变量文件内容（仅在首次安装且 .env 文件不存在时创建，升级不会覆盖）
if [[ -z "${ENV_DEFAULTS+x}" ]]; then
  if [[ "${APP_NAME}" == "nav" ]]; then
    read -r -d '' ENV_DEFAULTS <<EOF || true
# ${APP_NAME} 运行环境变量配置（修改后执行: ${APP_NAME}-service restart 或 systemctl restart ${APP_NAME}）
# 基础目录与端口（NAV_HTTP_PORT / NAV_HTTPS_PORT 设为 off 或 0 可关闭对应端口）
NAV_DATA_DIR=${DATA_DIR}
NAV_CERTS_DIR=${CONFIG_DIR}/certs
NAV_HTTP_PORT=8080
NAV_HTTPS_PORT=off
# NAV_BIND_HOST=127.0.0.1
# NAV_HTTP_REDIRECT_HTTPS=false

# 权限（RUN_USER=root 启动时会自动读取证书并降权到 PUID:PGID；监听 80/443 等特权端口时可设 NAV_KEEP_ROOT=true）
PUID=1000
PGID=1000
# NAV_KEEP_ROOT=false

# 数据库（默认 SQLite；如需 MySQL 请取消注释并填写 DSN）
NAV_DB_DRIVER=sqlite3
NAV_DB_DSN=${DATA_DIR}/nav.db
# APP_URL=https://nav.example.com

# 可选：安全探测 / 备份 / Redis / SMTP / OAuth / Turnstile
# NAV_ALLOW_LAN_PROBE=false
# NAV_BACKUP_RETENTION=7
# NAV_REDIS_URL=redis://127.0.0.1:6379/0
EOF
  else
    read -r -d '' ENV_DEFAULTS <<EOF || true
# 在此配置 ${APP_NAME} 运行所需的环境变量，修改后重启服务生效：
# PORT=8080
# HOST=0.0.0.0
EOF
  fi
fi

# 运行时可通过命令行参数覆盖的变量
TARGET_VERSION="${VERSION:-latest}"
GITHUB_PROXY="${GITHUB_PROXY:-}"            # 支持单个或多个（逗号分隔），如 https://p1.example/,https://p2.example/
GITHUB_TOKEN="${GITHUB_TOKEN:-}"            # 建议通过环境变量传入，避免出现在命令历史与 ps 输出中
ASSET_OVERRIDE=""
EXPECTED_SHA256="${EXPECTED_SHA256:-}"
SKIP_CHECKSUM=0
REQUIRE_CHECKSUM=0
FORCE=0
NO_SERVICE=0
NO_START=0
DRY_RUN=0
PURGE=0
ASSUME_YES=0
ACTION="install"

# 内部运行状态
TEMP_DIR=""
LOCK_FD=""
LOCK_FILE=""
INIT_SYSTEM=""
OS=""
OS_RE=""
ARCH=""
ARCH_RE=""
ARCH_ALT_RE=""
RESOLVED_TAG=""
RESOLVED_VERSION=""
RELEASE_JSON=""
ASSETS_TSV=""
SELECTED_NAME=""
SELECTED_URL=""
SELECTED_API_URL=""
SELECTED_SIZE=0
SELECTED_DIGEST=""
CHECKSUM_ASSET_NAME=""
CHECKSUM_ASSET_URL=""
CHECKSUM_ASSET_API_URL=""
UPGRADED_FROM=""
BACKUP_CREATED=0

BIN_PATH=""
BACKUP_PATH=""
ENV_FILE=""
VERSION_FILE=""
VERSION_BAK_FILE=""
SERVICE_FILE=""
OPENRC_FILE=""
LOGROTATE_FILE=""
LOG_OUT_FILE=""
LOG_ERR_FILE=""
RUN_GROUP=""

# ==============================================================================
# 日志与基础工具
# ==============================================================================
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_RED='\033[0;31m'; C_GRN='\033[0;32m'; C_YLW='\033[0;33m'; C_BLU='\033[0;34m'; C_DIM='\033[2m'; C_RST='\033[0m'
else
  C_RED=''; C_GRN=''; C_YLW=''; C_BLU=''; C_DIM=''; C_RST=''
fi

ts()   { date '+%Y-%m-%d %H:%M:%S'; }
log()  { printf '%s %b[INFO]%b  %s\n' "$(ts)" "$C_BLU" "$C_RST" "$*"; }
ok()   { printf '%s %b[OK]%b    %s\n' "$(ts)" "$C_GRN" "$C_RST" "$*"; }
warn() { printf '%s %b[WARN]%b  %s\n' "$(ts)" "$C_YLW" "$C_RST" "$*" >&2; }
die()  { printf '%s %b[ERROR]%b %s\n' "$(ts)" "$C_RED" "$C_RST" "$*" >&2; exit 1; }

cleanup() {
  if [[ -n "${TEMP_DIR:-}" && -d "${TEMP_DIR}" ]]; then
    rm -rf -- "${TEMP_DIR}"
  fi
}
trap cleanup EXIT
trap 'warn "操作被中断"; exit 130' INT TERM

has_cmd() { command -v "$1" >/dev/null 2>&1; }

trim() {
  local s="${1:-}"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

normalize_ver() {
  local v="${1:-}"
  v="$(trim "$v")"
  printf '%s' "${v#v}"
}

refresh_paths() {
  BIN_PATH="${INSTALL_DIR}/${APP_NAME}"
  BACKUP_PATH="${INSTALL_DIR}/.${APP_NAME}.bak"
  ENV_FILE="${CONFIG_DIR}/${APP_NAME}.env"
  VERSION_FILE="${CONFIG_DIR}/.installed_version"
  VERSION_BAK_FILE="${CONFIG_DIR}/.previous_version"
  SERVICE_FILE="/etc/systemd/system/${APP_NAME}.service"
  OPENRC_FILE="/etc/init.d/${APP_NAME}"
  LOGROTATE_FILE="/etc/logrotate.d/${APP_NAME}"
  LOG_OUT_FILE="${LOG_DIR}/${APP_NAME}.log"
  LOG_ERR_FILE="${LOG_DIR}/${APP_NAME}.err.log"
  LOCK_FILE="/var/lock/${APP_NAME}-install.lock"
}

validate_safe_name() {
  local label="$1" val="$2"
  [[ "$val" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$ ]] \
    || die "非法的 ${label}: '${val}'（仅允许字母、数字、点、下划线和短横线）"
}

validate_safe_repo() {
  local repo="$1"
  [[ "$repo" =~ ^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$ ]] \
    || die "非法的 GITHUB_REPO: '${repo}'（格式应为 owner/repo）"
}

validate_safe_path() {
  local label="$1" p="$2"
  [[ -n "$p" ]] || die "${label} 不能为空"
  [[ "$p" == /* ]] || die "${label} 必须是绝对路径: '${p}'"
  [[ "$p" != *$'\n'* && "$p" != *$'\r'* ]] || die "${label} 不能包含换行符"
  [[ "$p" != *".."* ]] || die "${label} 不能包含 '..': '${p}'"
  [[ "$p" != "/" ]] || die "${label} 不能为根目录 '/'"
  # 去除末尾斜杠（根目录已在上方拦截）
  while [[ "$p" == */ && "$p" != "/" ]]; do
    p="${p%/}"
  done
  printf '%s' "$p"
}

assert_safe_purge_dir() {
  local p="$1"
  case "$p" in
    ""|"/"|"/bin"|"/boot"|"/dev"|"/etc"|"/home"|"/lib"|"/lib64"|"/opt"|"/proc"|"/root"|"/run"|"/sbin"|"/srv"|"/sys"|"/tmp"|"/usr"|"/usr/bin"|"/usr/local"|"/usr/local/bin"|"/var"|"/var/log"|"/var/lib")
      die "拒绝删除受保护的系统目录: '${p}'"
      ;;
  esac
  # 必须至少有两级路径（例如 /opt/nav、/etc/nav）
  local stripped="${p#/}"
  [[ "$stripped" == */* ]] || die "拒绝删除层级过浅的目录: '${p}'"
}

validate_config() {
  validate_safe_name "APP_NAME" "$APP_NAME"
  validate_safe_name "BINARY_NAME" "$BINARY_NAME"
  validate_safe_repo "$GITHUB_REPO"
  [[ "$RUN_USER" =~ ^[a-z_][a-z0-9_-]{0,31}\$?$ ]] || die "非法的 RUN_USER: '${RUN_USER}'"
  [[ "$LOG_MODE" == "journal" || "$LOG_MODE" == "file" ]] || die "--log-mode 仅支持 journal 或 file"
  [[ "$DEFAULT_ARGS" != *$'\n'* && "$DEFAULT_ARGS" != *$'\r'* ]] || die "--args 不能包含换行符"
  [[ "$HEALTHCHECK_RETRIES" =~ ^[0-9]+$ ]] || die "HEALTHCHECK_RETRIES 必须为非负整数"
  [[ "$MIN_FREE_DISK_MB" =~ ^[0-9]+$ ]] || die "MIN_FREE_DISK_MB 必须为非负整数"

  INSTALL_DIR="$(validate_safe_path "INSTALL_DIR" "$INSTALL_DIR")"
  CONFIG_DIR="$(validate_safe_path "CONFIG_DIR" "$CONFIG_DIR")"
  DATA_DIR="$(validate_safe_path "DATA_DIR" "$DATA_DIR")"
  LOG_DIR="$(validate_safe_path "LOG_DIR" "$LOG_DIR")"

  if [[ -n "$EXPECTED_SHA256" ]]; then
    EXPECTED_SHA256="$(printf '%s' "$EXPECTED_SHA256" | tr '[:upper:]' '[:lower:]')"
    [[ "$EXPECTED_SHA256" =~ ^[0-9a-f]{64}$ ]] || die "--sha256 必须为 64 位十六进制 SHA-256 值"
  fi
  if [[ "$SKIP_CHECKSUM" -eq 1 && "$REQUIRE_CHECKSUM" -eq 1 ]]; then
    die "--skip-checksum 与 --require-checksum 不能同时使用"
  fi
  if [[ "$TARGET_VERSION" != "latest" ]]; then
    [[ "$TARGET_VERSION" =~ ^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$ ]] || die "非法的版本号标签: '${TARGET_VERSION}'"
  fi
  refresh_paths
}

require_root() {
  if [[ "${EUID}" -ne 0 ]]; then
    die "此操作需要 root 权限，请使用 sudo 或以 root 用户运行。"
  fi
}

acquire_lock() {
  [[ "$DRY_RUN" -eq 1 ]] && return 0
  if has_cmd flock && mkdir -p /var/lock 2>/dev/null; then
    exec {LOCK_FD}>"$LOCK_FILE"
    if ! flock -n "$LOCK_FD"; then
      die "检测到另一个 ${APP_NAME} 安装/升级进程正在运行（锁文件: ${LOCK_FILE}），请稍后重试。"
    fi
  fi
}

detect_init() {
  if [[ -d /run/systemd/system ]] && has_cmd systemctl; then
    INIT_SYSTEM="systemd"
  elif has_cmd rc-service && has_cmd rc-update; then
    INIT_SYSTEM="openrc"
  else
    INIT_SYSTEM="none"
  fi
}

format_bytes() {
  local b="${1:-0}"
  [[ "$b" =~ ^[0-9]+$ ]] || { printf '%s' "$b"; return; }
  if (( b >= 1048576 )); then
    awk -v n="$b" 'BEGIN { printf "%.2f MiB", n / 1048576 }'
  elif (( b >= 1024 )); then
    awk -v n="$b" 'BEGIN { printf "%.1f KiB", n / 1024 }'
  else
    printf '%d B' "$b"
  fi
}

check_disk_space() {
  local target_dir="$1" required_mb="$2"
  [[ "$required_mb" -le 0 ]] && return 0
  local probe_dir="$target_dir"
  while [[ ! -d "$probe_dir" && "$probe_dir" != "/" ]]; do
    probe_dir="$(dirname "$probe_dir")"
  done
  if has_cmd df; then
    local avail_kb
    avail_kb="$(df -Pk "$probe_dir" 2>/dev/null | awk 'NR==2 {print $4}')" || true
    if [[ "$avail_kb" =~ ^[0-9]+$ ]]; then
      local avail_mb=$(( avail_kb / 1024 ))
      if (( avail_mb < required_mb )); then
        die "磁盘空间不足（${probe_dir} 仅剩 ${avail_mb} MiB，至少需要 ${required_mb} MiB）"
      fi
    fi
  fi
}

read_installed_version() {
  if [[ -f "$VERSION_FILE" ]]; then
    trim "$(head -n1 "$VERSION_FILE" 2>/dev/null || true)"
  else
    printf ''
  fi
}

confirm_action() {
  local prompt="$1"
  if [[ "$ASSUME_YES" -eq 1 ]]; then
    return 0
  fi
  if [[ ! -t 0 ]]; then
    die "非交互式环境执行高危操作请显式添加 --yes 参数。"
  fi
  local ans
  printf '%s [y/N]: ' "$prompt" >&2
  read -r ans || return 1
  case "$ans" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

# ==============================================================================
# 帮助与参数解析
# ==============================================================================
usage() {
  cat <<EOF
用法: $(basename "$0") [命令/选项]

项目: ${APP_NAME} (${GITHUB_REPO})

命令（默认: install）:
  install             安装或平滑升级 ${APP_NAME}（已安装同版本时自动跳过）
  upgrade             同 install（升级并自动健康检查，失败自动回滚）
  rollback            回滚到上一次升级前备份的二进制并重启服务
  check               检查当前已安装版本与 GitHub 最新 Release 差异
  status              查看服务运行状态与当前版本
  logs                实时查看服务日志
  start | stop | restart   控制服务启停与重启
  uninstall           卸载服务与二进制（默认保留配置与数据目录）

选项:
  -v, --version TAG   安装指定 Release 版本（如 v1.2.3，默认 latest）
  --asset NAME        精确指定要下载的 Release asset 文件名
  --args ARGS         指定启动参数（覆盖默认 DEFAULT_ARGS）
  --user USER         指定运行用户（默认 ${RUN_USER}；非 root 自动创建系统用户）
  --proxy URL[,URL]   GitHub 下载加速前缀（支持逗号分隔多镜像自动回退）
  --token TOKEN       GitHub Token（强烈建议改用环境变量 GITHUB_TOKEN 传入）
  --sha256 HEX        手动指定期望的 SHA-256 校验值
  --skip-checksum     跳过 SHA-256 校验（不推荐）
  --require-checksum  若 Release 未提供 digest/校验文件则终止安装
  --force             即使本地已安装相同版本也强制重新下载并覆盖
  --no-service        仅安装二进制文件，不注册/启动系统服务
  --no-start          注册/更新系统服务但不立即启动或重启
  --log-mode MODE     日志模式: journal（默认）或 file（含 logrotate）
  --health-cmd CMD    自定义健康检查命令（nav 默认自动执行 --healthcheck）
  --purge             配合 uninstall 使用，连同配置/数据/日志目录一并删除
  -y, --yes           跳过高危操作（如 --purge）的交互式确认
  --dry-run           仅解析并打印将要下载的版本、文件、校验信息与路径，不做修改
  -h, --help          显示此帮助信息

环境变量覆盖示例:
  APP_NAME=url GITHUB_REPO=wimotek/url bash install.sh --dry-run
  GITHUB_TOKEN=ghp_xxx bash install.sh --version v1.2.3
  bash install.sh --proxy "https://mirror1.example.com/,https://mirror2.example.com/"
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      install|upgrade|--upgrade)     ACTION="install" ;;
      rollback|--rollback)           ACTION="rollback" ;;
      uninstall|--uninstall)         ACTION="uninstall" ;;
      check|--check)                 ACTION="check" ;;
      status|--status)               ACTION="status" ;;
      logs|--logs)                   ACTION="logs" ;;
      start|--start)                 ACTION="start" ;;
      stop|--stop)                   ACTION="stop" ;;
      restart|--restart)             ACTION="restart" ;;
      --purge)                       PURGE=1 ;;
      --force)                       FORCE=1 ;;
      --no-service)                  NO_SERVICE=1 ;;
      --no-start)                    NO_START=1 ;;
      --skip-checksum)               SKIP_CHECKSUM=1 ;;
      --require-checksum)            REQUIRE_CHECKSUM=1 ;;
      --dry-run)                     DRY_RUN=1 ;;
      -y|--yes)                      ASSUME_YES=1 ;;
      -v|--version)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定版本号"
        TARGET_VERSION="$2"; shift ;;
      --asset)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定文件名"
        ASSET_OVERRIDE="$2"; shift ;;
      --args)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定启动参数"
        DEFAULT_ARGS="$2"; shift ;;
      --user)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定用户名"
        RUN_USER="$2"; shift ;;
      --proxy)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定代理地址"
        GITHUB_PROXY="$2"; shift ;;
      --token)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定 Token"
        warn "建议通过环境变量 GITHUB_TOKEN 传入令牌，避免出现在命令历史与进程列表中。"
        GITHUB_TOKEN="$2"; shift ;;
      --sha256)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定 64 位 SHA-256"
        EXPECTED_SHA256="$2"; shift ;;
      --log-mode)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定日志模式 (journal|file)"
        LOG_MODE="$2"; shift ;;
      --health-cmd)
        [[ $# -ge 2 ]] || die "选项 $1 需要指定健康检查命令"
        HEALTHCHECK_CMD="$2"; shift ;;
      -h|--help)
        usage; exit 0 ;;
      *)
        die "未知参数: $1（使用 --help 查看帮助）" ;;
    esac
    shift
  done

  if [[ "$PURGE" -eq 1 && "$ACTION" != "uninstall" ]]; then
    die "--purge 仅能配合 uninstall 使用"
  fi
  validate_config
}

# ==============================================================================
# 系统与架构检测
# ==============================================================================
detect_platform() {
  local raw_os raw_arch
  raw_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  raw_arch="$(uname -m | tr '[:upper:]' '[:lower:]')"

  case "$raw_os" in
    linux*)  OS="linux";  OS_RE='linux' ;;
    darwin*) OS="darwin"; OS_RE='(darwin|macos|osx|mac)' ;;
    *)       die "不支持的操作系统: ${raw_os}" ;;
  esac

  case "$raw_arch" in
    x86_64|amd64)     ARCH="amd64";   ARCH_RE='(amd64|x86_64|x64)';             ARCH_ALT_RE='' ;;
    aarch64|arm64)    ARCH="arm64";   ARCH_RE='(arm64|aarch64)';                ARCH_ALT_RE='' ;;
    armv7l|armv7)     ARCH="armv7";   ARCH_RE='(armv7l|armv7|arm-v7|armhf)';    ARCH_ALT_RE='arm' ;;
    armv6l|armv6)     ARCH="armv6";   ARCH_RE='(armv6l|armv6|arm-v6)';          ARCH_ALT_RE='arm' ;;
    i386|i686|x86)    ARCH="386";     ARCH_RE='(386|i386|i686|x86)';            ARCH_ALT_RE='' ;;
    riscv64)          ARCH="riscv64"; ARCH_RE='riscv64';                        ARCH_ALT_RE='' ;;
    loongarch64|loong64) ARCH="loong64"; ARCH_RE='(loong64|loongarch64)';       ARCH_ALT_RE='' ;;
    *)                die "不支持的 CPU 架构: ${raw_arch}" ;;
  esac

  log "检测到平台: ${OS}/${ARCH} (init: ${INIT_SYSTEM})"
}

# ==============================================================================
# GitHub Release 元数据获取与智能匹配
# ==============================================================================
github_api_get() {
  local url="$1"
  local -a flags=(
    -fsSL --compressed --proto '=https' --tlsv1.2
    --retry 3 --retry-delay 1 --retry-connrefused
    --connect-timeout 10 --max-time 30
    -H "Accept: application/vnd.github+json"
    -H "X-GitHub-Api-Version: 2022-11-28"
    -H "User-Agent: ${APP_NAME}-installer/2.0"
  )
  # 仅向 GitHub 官方 API 域名发送令牌，避免泄露给第三方加速站
  if [[ -n "$GITHUB_TOKEN" && "$url" == https://api.github.com/* ]]; then
    flags+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
  fi
  curl "${flags[@]}" "$url"
}

fetch_release_json() {
  local api_url
  if [[ "$TARGET_VERSION" == "latest" ]]; then
    api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/latest"
  else
    api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${TARGET_VERSION}"
  fi

  log "正在获取 Release 信息: ${api_url}"
  if ! RELEASE_JSON="$(github_api_get "$api_url" 2>/dev/null)"; then
    if [[ "$TARGET_VERSION" != "latest" && "$TARGET_VERSION" != v* ]]; then
      api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/tags/v${TARGET_VERSION}"
      log "未找到标签，重试: ${api_url}"
      RELEASE_JSON="$(github_api_get "$api_url")" \
        || die "获取 Release 失败（请检查仓库名、版本号、网络、API 限流或是否需要设置 GITHUB_TOKEN）"
    else
      die "获取 Release 失败（请检查仓库名、版本号、网络、API 限流或是否需要设置 GITHUB_TOKEN）"
    fi
  fi
}

# 解析出 RESOLVED_TAG 和 ASSETS_TSV（每行: name<TAB>browser_download_url<TAB>api_url<TAB>size<TAB>digest）
parse_release_info() {
  if has_cmd jq; then
    RESOLVED_TAG="$(printf '%s' "$RELEASE_JSON" | jq -r '.tag_name // empty')"
    ASSETS_TSV="$(printf '%s' "$RELEASE_JSON" | jq -r '.assets[]? | [(.name // ""), (.browser_download_url // ""), (.url // ""), ((.size // 0) | tostring), (.digest // "")] | @tsv')"
  elif has_cmd python3; then
    local parsed
    parsed="$(printf '%s' "$RELEASE_JSON" | python3 -c '
import json, sys
data = json.load(sys.stdin)
print("TAG\t" + str(data.get("tag_name") or ""))
for a in data.get("assets") or []:
    print("ASSET\t{}\t{}\t{}\t{}\t{}".format(
        a.get("name") or "",
        a.get("browser_download_url") or "",
        a.get("url") or "",
        a.get("size") or 0,
        a.get("digest") or "",
    ))
')"
    RESOLVED_TAG="$(printf '%s\n' "$parsed" | awk -F'\t' '$1=="TAG"{print $2; exit}')"
    ASSETS_TSV="$(printf '%s\n' "$parsed" | awk -F'\t' '$1=="ASSET"{print $2"\t"$3"\t"$4"\t"$5"\t"$6}')"
  else
    # 无 jq/python3 时的兜底解析器：从 JSON 行/对象中提取 tag_name 与 assets 元数据
    RESOLVED_TAG="$(printf '%s' "$RELEASE_JSON" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n1 || true)"
    ASSETS_TSV="$(printf '%s' "$RELEASE_JSON" | awk '
      BEGIN { in_assets=0; name=""; url=""; api=""; size="0"; digest="" }
      function emit() {
        if (name != "" && (url != "" || api != "")) {
          print name "\t" url "\t" api "\t" size "\t" digest
        }
        name=""; url=""; api=""; size="0"; digest=""
      }
      {
        s=$0
        if (s ~ /"assets"[[:space:]]*:[[:space:]]*\[/) in_assets=1
        if (!in_assets) next
        while (length(s) > 0) {
          if (match(s, /"(name|url|browser_download_url|digest)"[[:space:]]*:[[:space:]]*"[^"]*"/)) {
            pair = substr(s, RSTART, RLENGTH)
            s = substr(s, RSTART + RLENGTH)
            k = pair; sub(/^"/, "", k); sub(/".*$/, "", k)
            v = pair; sub(/^[^:]*:[[:space:]]*"/, "", v); sub(/"$/, "", v)
            if (k == "name" && name != "") emit()
            if (k == "name") name = v
            else if (k == "browser_download_url") url = v
            else if (k == "url" && v ~ /\/releases\/assets\//) api = v
            else if (k == "digest") digest = v
          } else if (match(s, /"size"[[:space:]]*:[[:space:]]*[0-9]+/)) {
            pair = substr(s, RSTART, RLENGTH)
            s = substr(s, RSTART + RLENGTH)
            v = pair; sub(/^[^:]*:[[:space:]]*/, "", v)
            size = v
          } else {
            break
          }
        }
      }
      END { emit() }
    ')"
  fi

  [[ -n "$RESOLVED_TAG" ]] || die "未能从 GitHub API 响应中解析出 tag_name"
  RESOLVED_VERSION="$(normalize_ver "$RESOLVED_TAG")"
  [[ -n "$ASSETS_TSV" ]] || die "Release ${RESOLVED_TAG} 不包含任何可下载的 assets"
}

is_ignored_non_binary_asset() {
  local lower="$1"
  [[ "$lower" =~ \.(sha256|sha256sum|sha512|md5|sig|asc|pem|txt|md|json|yaml|yml|deb|rpm|apk|dmg|pkg|msi|exe|source)$ ]] && return 0
  [[ "$lower" =~ (checksum|sha256sum|sha512sum|source) ]] && return 0
  return 1
}

matches_token_boundary() {
  local text="$1" pattern="$2"
  [[ "$text" =~ (^|[^a-z0-9])${pattern}([^a-z0-9]|$) ]]
}

has_other_os_token() {
  local lower="$1"
  if [[ "$OS" == "linux" ]]; then
    [[ "$lower" =~ (^|[^a-z0-9])(darwin|macos|osx|mac|windows|win32|win64|win|freebsd|openbsd|netbsd|android|solaris)([^a-z0-9]|$) ]]
  else
    [[ "$lower" =~ (^|[^a-z0-9])(linux|windows|win32|win64|win|freebsd|openbsd|netbsd|android|solaris)([^a-z0-9]|$) ]]
  fi
}

select_asset() {
  SELECTED_NAME=""
  SELECTED_URL=""
  SELECTED_API_URL=""
  SELECTED_SIZE=0
  SELECTED_DIGEST=""
  CHECKSUM_ASSET_NAME=""
  CHECKSUM_ASSET_URL=""
  CHECKSUM_ASSET_API_URL=""

  local -a tier1=() tier2=() tier3=()
  local name url api size digest lower

  while IFS=$'\t' read -r name url api size digest; do
    [[ -n "$name" ]] || continue
    lower="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"

    # 记录外部校验文件（优先匹配通用校验清单）
    if [[ -z "$CHECKSUM_ASSET_URL" ]]; then
      case "$lower" in
        checksums.txt|sha256sums|sha256sums.txt|checksum.sha256|*.sha256|*.sha256sum)
          if [[ "$lower" == "checksums.txt" || "$lower" == "sha256sums" || "$lower" == "sha256sums.txt" || "$lower" == "checksum.sha256" ]]; then
            CHECKSUM_ASSET_NAME="$name"
            CHECKSUM_ASSET_URL="$url"
            CHECKSUM_ASSET_API_URL="$api"
          fi
          ;;
      esac
    fi

    if [[ -n "$ASSET_OVERRIDE" ]]; then
      if [[ "$name" == "$ASSET_OVERRIDE" ]]; then
        tier1=("${name}"$'\t'"${url}"$'\t'"${api}"$'\t'"${size}"$'\t'"${digest}")
        break
      fi
      continue
    fi

    if [[ -n "$ASSET_PATTERN" ]]; then
      if [[ "$name" =~ $ASSET_PATTERN ]]; then
        tier1+=("${name}"$'\t'"${url}"$'\t'"${api}"$'\t'"${size}"$'\t'"${digest}")
      fi
      continue
    fi

    if is_ignored_non_binary_asset "$lower"; then
      continue
    fi

    local arch_ok=0
    if matches_token_boundary "$lower" "$ARCH_RE"; then
      arch_ok=1
    elif [[ -n "$ARCH_ALT_RE" ]] && matches_token_boundary "$lower" "$ARCH_ALT_RE" && ! [[ "$lower" =~ (arm64|aarch64) ]]; then
      arch_ok=1
    fi
    [[ "$arch_ok" -eq 1 ]] || continue

    if matches_token_boundary "$lower" "$OS_RE"; then
      tier1+=("${name}"$'\t'"${url}"$'\t'"${api}"$'\t'"${size}"$'\t'"${digest}")
    elif [[ "$OS" == "linux" ]] && ! has_other_os_token "$lower"; then
      # 兼容无 os 字段的 Linux 归档（如 wimotek/nav 的 nav-1.2.3-amd64.tar.gz / nav-1.2.3-arm-v7.tar.gz）
      tier2+=("${name}"$'\t'"${url}"$'\t'"${api}"$'\t'"${size}"$'\t'"${digest}")
    elif ! has_other_os_token "$lower"; then
      tier3+=("${name}"$'\t'"${url}"$'\t'"${api}"$'\t'"${size}"$'\t'"${digest}")
    fi
  done <<< "$ASSETS_TSV"

  local chosen=""
  if [[ ${#tier1[@]} -gt 0 ]]; then
    chosen="${tier1[0]}"
  elif [[ ${#tier2[@]} -gt 0 ]]; then
    chosen="${tier2[0]}"
  elif [[ ${#tier3[@]} -gt 0 ]]; then
    chosen="${tier3[0]}"
  fi

  if [[ -z "$chosen" ]]; then
    warn "Release ${RESOLVED_TAG} 中未找到匹配 ${OS}/${ARCH} 的文件。可用文件列表："
    while IFS=$'\t' read -r name _ _ size _; do
      [[ -n "$name" ]] && printf '  - %s (%s)\n' "$name" "$(format_bytes "$size")" >&2
    done <<< "$ASSETS_TSV"
    die "请使用 --asset <文件名> 精确指定。"
  fi

  IFS=$'\t' read -r SELECTED_NAME SELECTED_URL SELECTED_API_URL SELECTED_SIZE SELECTED_DIGEST <<< "$chosen"

  # 尝试寻找与所选文件精确对应的 .sha256 / .sha256sum 校验文件
  local exact_sha_name_lower
  exact_sha_name_lower="$(printf '%s' "${SELECTED_NAME}" | tr '[:upper:]' '[:lower:]')"
  while IFS=$'\t' read -r name url api _ _; do
    [[ -n "$name" ]] || continue
    lower="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
    if [[ "$lower" == "${exact_sha_name_lower}.sha256" || "$lower" == "${exact_sha_name_lower}.sha256sum" ]]; then
      CHECKSUM_ASSET_NAME="$name"
      CHECKSUM_ASSET_URL="$url"
      CHECKSUM_ASSET_API_URL="$api"
      break
    fi
  done <<< "$ASSETS_TSV"
}

# ==============================================================================
# 下载与 SHA-256 完整性校验
# ==============================================================================
build_proxy_candidates() {
  PROXY_LIST=()
  if [[ -n "$GITHUB_PROXY" ]]; then
    local raw_p p
    local old_ifs="$IFS"
    IFS=',' read -r -a _parts <<< "$GITHUB_PROXY"
    IFS="$old_ifs"
    for raw_p in "${_parts[@]}"; do
      p="$(trim "$raw_p")"
      [[ -n "$p" ]] || continue
      if [[ "$p" != https://* && "$p" != http://* ]]; then
        die "代理地址必须以 https:// 或 http:// 开头: '${p}'"
      fi
      if [[ "$p" == http://* ]]; then
        warn "检测到明文 HTTP 代理 '${p}'，强烈建议改用 HTTPS 代理。"
      fi
      [[ "$p" == */ ]] || p="${p}/"
      PROXY_LIST+=("$p")
    done
  fi
}

download_github_asset() {
  local browser_url="$1" api_url="$2" out_file="$3" label="$4"
  local progress_flag="-sS"
  [[ -t 2 ]] && progress_flag="-#"

  # 私有仓库令牌模式：直接走 GitHub API 端点（不经第三方代理，防止令牌泄露）
  if [[ -n "$GITHUB_TOKEN" && "$api_url" == https://api.github.com/* ]]; then
    if [[ -n "$GITHUB_PROXY" ]]; then
      warn "已设置 GITHUB_TOKEN，为避免令牌泄露给第三方代理，${label} 将直连 GitHub API 下载。"
    fi
    log "正在通过 GitHub API 下载 ${label}..."
    curl "$progress_flag" -f -L --proto '=https' --tlsv1.2 \
      --retry 3 --retry-delay 1 --retry-connrefused \
      --connect-timeout 10 --max-time 300 --speed-limit 1024 --speed-time 30 \
      -H "Authorization: Bearer ${GITHUB_TOKEN}" \
      -H "Accept: application/octet-stream" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "User-Agent: ${APP_NAME}-installer/2.0" \
      -o "$out_file" "$api_url" || die "下载 ${label} 失败"
    return 0
  fi

  local -a candidates=()
  build_proxy_candidates
  local p
  if [[ ${#PROXY_LIST[@]} -gt 0 ]]; then
    for p in "${PROXY_LIST[@]}"; do
      candidates+=("${p}${browser_url}")
    done
    # 全部代理失败后自动尝试直连回退
    candidates+=("$browser_url")
  else
    candidates+=("$browser_url")
  fi

  local url attempt=0 proto_flag='=https'
  for url in "${candidates[@]}"; do
    attempt=$((attempt + 1))
    proto_flag='=https'
    [[ "$url" == http://* ]] && proto_flag='=http,https'
    log "正在下载 ${label} (${attempt}/${#candidates[@]}): ${url}"
    if curl "$progress_flag" -f -L --proto "$proto_flag" --tlsv1.2 \
        --retry 2 --retry-delay 1 --retry-connrefused \
        --connect-timeout 10 --max-time 300 --speed-limit 1024 --speed-time 30 \
        -H "User-Agent: ${APP_NAME}-installer/2.0" \
        -o "$out_file" "$url"; then
      return 0
    fi
    warn "从 ${url} 下载失败，尝试下一个源..."
    rm -f -- "$out_file"
  done
  die "所有下载源均失败: ${label}"
}

compute_sha256() {
  local file="$1"
  if has_cmd sha256sum; then
    sha256sum "$file" | awk '{print tolower($1)}'
  elif has_cmd shasum; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  elif has_cmd openssl; then
    openssl dgst -sha256 "$file" | awk '{print tolower($NF)}'
  else
    return 1
  fi
}

verify_asset_checksum() {
  local file="$1"
  if [[ "$SKIP_CHECKSUM" -eq 1 ]]; then
    warn "已根据 --skip-checksum 跳过 SHA-256 完整性校验。"
    return 0
  fi

  local expected="" source_desc=""
  if [[ -n "$EXPECTED_SHA256" ]]; then
    expected="$EXPECTED_SHA256"
    source_desc="--sha256 参数"
  elif [[ "$SELECTED_DIGEST" =~ ^sha256:([0-9a-fA-F]{64})$ ]]; then
    expected="$(printf '%s' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]')"
    source_desc="GitHub Release API digest"
  elif [[ -n "$CHECKSUM_ASSET_URL" || -n "$CHECKSUM_ASSET_API_URL" ]]; then
    local sum_file="${TEMP_DIR}/checksums.txt"
    download_github_asset "$CHECKSUM_ASSET_URL" "$CHECKSUM_ASSET_API_URL" "$sum_file" "$CHECKSUM_ASSET_NAME"
    # 支持标准 "<hash>  <filename>"、"<hash> *<filename>" 或单文件纯 "<hash>"
    local parsed_sum
    parsed_sum="$(awk -v target="$SELECTED_NAME" '
      {
        line=$0
        sub(/\r$/, "", line)
        if (NF == 1 && line ~ /^[0-9a-fA-F]{64}$/) { only=tolower(line); count++ }
        else if (NF >= 2 && $1 ~ /^[0-9a-fA-F]{64}$/) {
          fname=$2; sub(/^\*/, "", fname); sub(/^\.\//, "", fname)
          if (fname == target) { print tolower($1); exit }
        }
      }
      END { if (count == 1 && only != "") print only }
    ' "$sum_file")"
    if [[ -n "$parsed_sum" ]]; then
      expected="$parsed_sum"
      source_desc="校验文件 ${CHECKSUM_ASSET_NAME}"
    fi
  fi

  if [[ -z "$expected" ]]; then
    if [[ "$REQUIRE_CHECKSUM" -eq 1 ]]; then
      die "已启用 --require-checksum，但未找到任何 SHA-256 校验值。"
    fi
    warn "该 Release 未提供 SHA-256 digest 或校验文件，已继续安装（可传 --sha256 手动校验）。"
    return 0
  fi

  local actual
  if ! actual="$(compute_sha256 "$file")"; then
    if [[ "$REQUIRE_CHECKSUM" -eq 1 ]]; then
      die "系统缺少 sha256sum / shasum / openssl，无法完成校验。"
    fi
    warn "系统缺少 sha256sum / shasum / openssl，跳过校验。"
    return 0
  fi

  if [[ "$actual" != "$expected" ]]; then
    die "SHA-256 校验失败！来源: ${source_desc}，期望: ${expected}，实际: ${actual}"
  fi
  ok "SHA-256 校验通过（来源: ${source_desc}）"
}

# ==============================================================================
# 安全解压与二进制校验（防 Zip-Slip / 路径穿越 / 符号链接攻击）
# ==============================================================================
check_archive_safety_tar() {
  local archive="$1"
  local entries
  entries="$(tar -tzf "$archive" 2>/dev/null || tar -tf "$archive" 2>/dev/null)" || die "归档文件损坏或无法读取: ${archive}"
  local entry
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    [[ "$entry" != /* ]] || die "检测到危险的绝对路径归档条目: ${entry}"
    if [[ "$entry" == ".." || "$entry" == ../* || "$entry" == */../* || "$entry" == */.. ]]; then
      die "检测到危险的路径穿越归档条目: ${entry}"
    fi
  done <<< "$entries"
}

check_archive_safety_zip() {
  local archive="$1"
  local entries
  entries="$(unzip -Z1 "$archive" 2>/dev/null)" || die "ZIP 文件损坏或无法读取: ${archive}"
  local entry
  while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    [[ "$entry" != /* ]] || die "检测到危险的绝对路径 ZIP 条目: ${entry}"
    if [[ "$entry" == ".." || "$entry" == ../* || "$entry" == */../* || "$entry" == */.. ]]; then
      die "检测到危险的路径穿越 ZIP 条目: ${entry}"
    fi
  done <<< "$entries"
}

verify_extracted_binary() {
  local bin="$1"
  [[ -f "$bin" && ! -L "$bin" ]] || die "目标二进制不是有效普通文件: ${bin}"
  [[ -s "$bin" ]] || die "目标二进制文件为空: ${bin}"

  # Linux 下检查 ELF 魔数，避免误装错平台文件或 HTML 错误页
  if [[ "$OS" == "linux" ]]; then
    local magic=""
    if has_cmd od; then
      magic="$(od -An -tx1 -N4 "$bin" 2>/dev/null | tr -d ' \n' || true)"
    elif has_cmd hexdump; then
      magic="$(hexdump -vn4 -e '4/1 "%02x"' "$bin" 2>/dev/null || true)"
    fi
    if [[ -n "$magic" && "$magic" != "7f454c46" ]]; then
      die "下载的文件不是有效的 Linux ELF 可执行文件（magic=${magic}），请检查下载源或 --asset 参数。"
    fi
  fi
}

extract_binary() {
  local archive="$1" out_dir="$2"
  mkdir -p "$out_dir"
  chmod 700 "$out_dir"

  local lower
  lower="$(printf '%s' "$SELECTED_NAME" | tr '[:upper:]' '[:lower:]')"
  case "$lower" in
    *.tar.gz|*.tgz)
      has_cmd tar || die "需要 tar 才能解压 ${SELECTED_NAME}"
      check_archive_safety_tar "$archive"
      tar --no-same-owner --no-same-permissions -xzf "$archive" -C "$out_dir"
      ;;
    *.tar.xz|*.txz)
      has_cmd tar || die "需要 tar 才能解压 ${SELECTED_NAME}"
      check_archive_safety_tar "$archive"
      tar --no-same-owner --no-same-permissions -xJf "$archive" -C "$out_dir"
      ;;
    *.tar.zst)
      has_cmd tar || die "需要 tar 才能解压 ${SELECTED_NAME}"
      check_archive_safety_tar "$archive"
      tar --no-same-owner --no-same-permissions --zstd -xf "$archive" -C "$out_dir"
      ;;
    *.zip)
      has_cmd unzip || die "需要 unzip 才能解压 ${SELECTED_NAME}"
      check_archive_safety_zip "$archive"
      unzip -q -o "$archive" -d "$out_dir"
      ;;
    *.gz)
      has_cmd gzip || die "需要 gzip 才能解压 ${SELECTED_NAME}"
      gzip -dc "$archive" > "${out_dir}/${BINARY_NAME}"
      ;;
    *)
      # 直接是单二进制文件
      cp -f -- "$archive" "${out_dir}/${BINARY_NAME}"
      ;;
  esac

  local found=""
  if [[ -f "${out_dir}/${BINARY_NAME}" && ! -L "${out_dir}/${BINARY_NAME}" ]]; then
    found="${out_dir}/${BINARY_NAME}"
  else
    found="$(find "$out_dir" -maxdepth 4 -type f -name "$BINARY_NAME" | head -n1 || true)"
  fi
  if [[ -z "$found" && "$BINARY_NAME" != "$APP_NAME" ]]; then
    found="$(find "$out_dir" -maxdepth 4 -type f -name "$APP_NAME" | head -n1 || true)"
  fi
  [[ -n "$found" ]] || die "在 ${SELECTED_NAME} 中未找到可执行文件 '${BINARY_NAME}'"
  verify_extracted_binary "$found"
  printf '%s' "$found"
}

# ==============================================================================
# 运行用户、目录与服务管理
# ==============================================================================
ensure_user_and_dirs() {
  if [[ "$RUN_USER" == "root" ]]; then
    RUN_GROUP="root"
  else
    if ! id -u "$RUN_USER" >/dev/null 2>&1; then
      local nologin_shell="/usr/sbin/nologin"
      [[ -x "$nologin_shell" ]] || nologin_shell="/sbin/nologin"
      [[ -x "$nologin_shell" ]] || nologin_shell="/bin/false"
      if has_cmd useradd; then
        useradd --system --no-create-home --shell "$nologin_shell" --user-group "$RUN_USER"
      elif has_cmd adduser; then
        adduser -S -D -H -s "$nologin_shell" "$RUN_USER"
      else
        die "无法自动创建系统用户 ${RUN_USER}（缺少 useradd/adduser）"
      fi
      ok "已创建无登录权限系统用户: ${RUN_USER}"
    fi
    RUN_GROUP="$(id -gn "$RUN_USER")"
  fi

  mkdir -p "$INSTALL_DIR" "$CONFIG_DIR" "$DATA_DIR" "$LOG_DIR"
  chmod 755 "$INSTALL_DIR"
  chmod 750 "$CONFIG_DIR" "$DATA_DIR" "$LOG_DIR"
  chown "${RUN_USER}:${RUN_GROUP}" "$DATA_DIR" "$LOG_DIR"
  if [[ "$RUN_USER" == "root" ]]; then
    chown root:root "$CONFIG_DIR"
  else
    chown "root:${RUN_GROUP}" "$CONFIG_DIR"
  fi

  if [[ "$APP_NAME" == "nav" ]]; then
    mkdir -p "${CONFIG_DIR}/certs"
    chmod 750 "${CONFIG_DIR}/certs"
    chown "${RUN_USER}:${RUN_GROUP}" "${CONFIG_DIR}/certs"
  fi

  if [[ ! -f "$ENV_FILE" ]]; then
    local old_umask
    old_umask="$(umask)"
    umask 077
    printf '%s\n' "$ENV_DEFAULTS" > "$ENV_FILE"
    umask "$old_umask"
    if [[ "$RUN_USER" == "root" ]]; then
      chown root:root "$ENV_FILE"
      chmod 600 "$ENV_FILE"
    else
      chown "root:${RUN_GROUP}" "$ENV_FILE"
      chmod 640 "$ENV_FILE"
    fi
    ok "已创建默认配置文件: ${ENV_FILE}（权限已收紧）"
  else
    # 不覆盖现有配置，但提醒或收紧过宽权限
    if [[ "$RUN_USER" == "root" ]]; then
      chmod 600 "$ENV_FILE"
    else
      chown "root:${RUN_GROUP}" "$ENV_FILE"
      chmod 640 "$ENV_FILE"
    fi
    log "保留已有配置文件: ${ENV_FILE}"
  fi
}

install_binary_atomic() {
  local src_bin="$1"
  local tmp_target="${INSTALL_DIR}/.${APP_NAME}.tmp.$$"

  BACKUP_CREATED=0
  if [[ -f "$BIN_PATH" && ! -L "$BIN_PATH" ]]; then
    cp -pf -- "$BIN_PATH" "$BACKUP_PATH"
    BACKUP_CREATED=1
  fi

  install -m 0755 -o root -g root -- "$src_bin" "$tmp_target"
  mv -f -- "$tmp_target" "$BIN_PATH"
  ok "已安装二进制: ${BIN_PATH}"
}

write_version_stamp() {
  local tag="$1"
  local cur=""
  cur="$(read_installed_version)"
  if [[ -n "$cur" && "$cur" != "$tag" ]]; then
    local tmp_bak="${CONFIG_DIR}/.previous_version.tmp.$$"
    printf '%s\n' "$cur" > "$tmp_bak"
    chmod 644 "$tmp_bak"
    mv -f -- "$tmp_bak" "$VERSION_BAK_FILE"
  fi
  local tmp_ver="${CONFIG_DIR}/.installed_version.tmp.$$"
  printf '%s\n' "$tag" > "$tmp_ver"
  chmod 644 "$tmp_ver"
  mv -f -- "$tmp_ver" "$VERSION_FILE"
}

write_logrotate_config() {
  [[ "$LOG_MODE" == "file" && -d /etc/logrotate.d ]] || return 0
  cat > "$LOGROTATE_FILE" <<EOF
${LOG_DIR}/*.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
EOF
  chmod 644 "$LOGROTATE_FILE"
  ok "已配置日志轮转: ${LOGROTATE_FILE}"
}

register_systemd_service() {
  local exec_line="${BIN_PATH}"
  [[ -n "$DEFAULT_ARGS" ]] && exec_line="${exec_line} ${DEFAULT_ARGS}"

  local log_block=""
  if [[ "$LOG_MODE" == "file" ]]; then
    touch "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    chown "${RUN_USER}:${RUN_GROUP}" "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    chmod 640 "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    log_block="StandardOutput=append:${LOG_OUT_FILE}
StandardError=append:${LOG_ERR_FILE}"
    write_logrotate_config
  else
    log_block="StandardOutput=journal
StandardError=journal
SyslogIdentifier=${APP_NAME}"
  fi

  local harden_block="NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
ReadWritePaths=${DATA_DIR} ${LOG_DIR}"
  if [[ "$RUN_USER" != "root" ]]; then
    harden_block="${harden_block}
RestrictSUIDSGID=true
LockPersonality=true
AmbientCapabilities=CAP_NET_BIND_SERVICE"
  fi

  cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=${APP_DESC}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
Group=${RUN_GROUP}
WorkingDirectory=${DATA_DIR}
EnvironmentFile=-${ENV_FILE}
ExecStart=${exec_line}
Restart=on-failure
RestartSec=5
TimeoutStopSec=20
LimitNOFILE=65536
${log_block}
${harden_block}

[Install]
WantedBy=multi-user.target
EOF
  chmod 644 "$SERVICE_FILE"
  systemctl daemon-reload
  systemctl enable "$APP_NAME" >/dev/null 2>&1 || true
  ok "已注册并启用 systemd 服务: ${SERVICE_FILE}"
}

register_openrc_service() {
  local extra_log=""
  if [[ "$LOG_MODE" == "file" ]]; then
    touch "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    chown "${RUN_USER}:${RUN_GROUP}" "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    chmod 640 "$LOG_OUT_FILE" "$LOG_ERR_FILE"
    extra_log="output_log=\"${LOG_OUT_FILE}\"
error_log=\"${LOG_ERR_FILE}\""
    write_logrotate_config
  fi

  cat > "$OPENRC_FILE" <<EOF
#!/sbin/openrc-run

name="${APP_NAME}"
description="${APP_DESC}"
command="${BIN_PATH}"
command_args="${DEFAULT_ARGS}"
command_user="${RUN_USER}:${RUN_GROUP}"
directory="${DATA_DIR}"
command_background="yes"
pidfile="/run/\${RC_SVCNAME}.pid"
${extra_log}

depend() {
  need net
  after firewall
}

start_pre() {
  if [ -f "${ENV_FILE}" ]; then
    set -a
    . "${ENV_FILE}"
    set +a
  fi
}
EOF
  chmod 755 "$OPENRC_FILE"
  rc-update add "$APP_NAME" default >/dev/null 2>&1 || true
  ok "已注册并启用 OpenRC 服务: ${OPENRC_FILE}"
}

register_service() {
  case "$INIT_SYSTEM" in
    systemd) register_systemd_service ;;
    openrc)  register_openrc_service ;;
    none)    warn "未检测到 systemd 或 OpenRC，已跳过系统服务注册。可手动运行: ${BIN_PATH} ${DEFAULT_ARGS}" ;;
  esac
}

run_healthcheck_once() {
  local cmd="$HEALTHCHECK_CMD"
  if [[ -z "$cmd" && "$APP_NAME" == "nav" ]]; then
    cmd="${BIN_PATH} --healthcheck"
  fi
  if [[ -z "$cmd" ]]; then
    return 0
  fi
  # 在子 shell 加载环境变量后执行健康检查
  (
    if [[ -f "$ENV_FILE" ]]; then
      set -a
      # shellcheck disable=SC1090
      . "$ENV_FILE"
      set +a
    fi
    sh -c "$cmd" >/dev/null 2>&1
  )
}

wait_for_service_healthy() {
  local retries="$HEALTHCHECK_RETRIES"
  [[ "$retries" -lt 1 ]] && retries=1
  local i=0
  while (( i < retries )); do
    i=$((i + 1))
    case "$INIT_SYSTEM" in
      systemd)
        if ! systemctl is-active --quiet "$APP_NAME"; then
          sleep 1
          continue
        fi
        ;;
      openrc)
        if ! rc-service "$APP_NAME" status >/dev/null 2>&1; then
          sleep 1
          continue
        fi
        ;;
    esac
    if run_healthcheck_once; then
      return 0
    fi
    sleep 1
  done
  return 1
}

show_recent_logs_on_failure() {
  warn "最近日志输出（供排查）："
  if [[ "$LOG_MODE" == "file" && -f "$LOG_ERR_FILE" ]]; then
    tail -n 25 "$LOG_ERR_FILE" >&2 || true
  elif [[ "$INIT_SYSTEM" == "systemd" ]]; then
    journalctl -u "$APP_NAME" -n 25 --no-pager >&2 || true
  fi
}

start_or_restart_service() {
  case "$INIT_SYSTEM" in
    systemd)
      if systemctl is-active --quiet "$APP_NAME"; then
        systemctl restart "$APP_NAME"
      else
        systemctl start "$APP_NAME"
      fi
      ;;
    openrc)
      rc-service "$APP_NAME" restart || rc-service "$APP_NAME" start
      ;;
    none)
      return 0
      ;;
  esac
}

rollback_binary_and_service() {
  [[ -f "$BACKUP_PATH" ]] || die "未找到可回滚的备份文件: ${BACKUP_PATH}"
  log "正在回滚至备份二进制: ${BACKUP_PATH} -> ${BIN_PATH}"
  local tmp_restore="${INSTALL_DIR}/.${APP_NAME}.restore.$$"
  cp -pf -- "$BACKUP_PATH" "$tmp_restore"
  mv -f -- "$tmp_restore" "$BIN_PATH"
  if [[ -f "$VERSION_BAK_FILE" ]]; then
    local prev_ver
    prev_ver="$(trim "$(head -n1 "$VERSION_BAK_FILE" 2>/dev/null || true)")"
    if [[ -n "$prev_ver" ]]; then
      printf '%s\n' "$prev_ver" > "$VERSION_FILE"
      chmod 644 "$VERSION_FILE"
    fi
  else
    rm -f -- "$VERSION_FILE"
  fi
  if [[ "$NO_SERVICE" -eq 0 && "$INIT_SYSTEM" != "none" ]]; then
    start_or_restart_service || true
    if wait_for_service_healthy; then
      ok "已成功回滚并恢复服务运行。"
    else
      warn "已回滚二进制，但健康检查仍未通过，请查看日志。"
      show_recent_logs_on_failure
    fi
  fi
}

# ==============================================================================
# 命令实现
# ==============================================================================
print_dry_run_summary() {
  local current_ver checksum_info
  current_ver="$(read_installed_version)"
  if [[ "$SKIP_CHECKSUM" -eq 1 ]]; then
    checksum_info="跳过 (--skip-checksum)"
  elif [[ -n "$EXPECTED_SHA256" ]]; then
    checksum_info="手动指定 (--sha256)"
  elif [[ "$SELECTED_DIGEST" =~ ^sha256: ]]; then
    checksum_info="GitHub API digest (${SELECTED_DIGEST})"
  elif [[ -n "$CHECKSUM_ASSET_NAME" ]]; then
    checksum_info="校验文件 (${CHECKSUM_ASSET_NAME})"
  else
    checksum_info="未提供"
  fi

  cat <<EOF

================= Dry Run 预览（未做任何修改）=================
  项目:       ${APP_NAME} (${GITHUB_REPO})
  平台:       ${OS}/${ARCH} (init: ${INIT_SYSTEM})
  当前版本:   ${current_ver:-未安装}
  目标版本:   ${RESOLVED_TAG}
  匹配文件:   ${SELECTED_NAME} ($(format_bytes "$SELECTED_SIZE"))
  下载地址:   ${SELECTED_URL}
  完整性校验: ${checksum_info}
  加速代理:   ${GITHUB_PROXY:-无（直连 GitHub）}
  安装路径:   ${BIN_PATH}
  配置目录:   ${CONFIG_DIR} (环境变量: ${ENV_FILE})
  数据目录:   ${DATA_DIR}
  日志模式:   ${LOG_MODE} (${LOG_DIR})
  运行用户:   ${RUN_USER}
  服务管理:   $( [[ "$NO_SERVICE" -eq 1 ]] && echo "跳过 (--no-service)" || echo "${INIT_SYSTEM}$( [[ "$NO_START" -eq 1 ]] && echo "（仅注册不启动）" || true )" )
================================================================
EOF
}

print_install_summary() {
  cat <<EOF

================== 安装 / 升级完成 ==================
  项目版本:   ${APP_NAME} ${RESOLVED_TAG}
  二进制:     ${BIN_PATH}
  配置文件:   ${ENV_FILE}
  数据目录:   ${DATA_DIR}
  查看状态:   $(basename "$0") status
  实时日志:   $(basename "$0") logs
  平滑回滚:   $(basename "$0") rollback
=====================================================
EOF
  if [[ "$APP_NAME" == "nav" ]]; then
    log "提示：默认端口配置见 ${ENV_FILE}（NAV_HTTP_PORT=8080，NAV_HTTPS_PORT=off），修改后重启生效。"
  fi
}

do_check() {
  detect_platform
  fetch_release_json
  parse_release_info
  select_asset
  local current_ver
  current_ver="$(read_installed_version)"
  printf '当前版本: %s\n' "${current_ver:-未安装}"
  printf '最新版本: %s\n' "${RESOLVED_TAG}"
  printf '匹配文件: %s (%s)\n' "${SELECTED_NAME}" "$(format_bytes "$SELECTED_SIZE")"
  if [[ -n "$current_ver" && "$(normalize_ver "$current_ver")" == "$RESOLVED_VERSION" ]]; then
    ok "当前已是最新版本。"
  else
    log "发现新版本或尚未安装，可执行: $(basename "$0") upgrade"
  fi
}

do_install() {
  if [[ "$DRY_RUN" -eq 0 ]]; then
    require_root
    acquire_lock
  fi

  has_cmd curl || die "缺少依赖命令: curl"
  has_cmd mktemp || die "缺少依赖命令: mktemp"
  has_cmd install || die "缺少依赖命令: install"

  detect_platform
  fetch_release_json
  parse_release_info
  select_asset

  if [[ "$DRY_RUN" -eq 1 ]]; then
    print_dry_run_summary
    return 0
  fi

  local current_ver
  current_ver="$(read_installed_version)"
  UPGRADED_FROM="$current_ver"
  if [[ "$FORCE" -eq 0 && -n "$current_ver" && -x "$BIN_PATH" && "$(normalize_ver "$current_ver")" == "$RESOLVED_VERSION" ]]; then
    ok "${APP_NAME} 已是 ${RESOLVED_TAG}，无需重复下载（如需强制重装请加 --force）。"
    return 0
  fi

  # 根据文件大小动态计算最低空间要求（至少 MIN_FREE_DISK_MB 或 3x 压缩包大小）
  local req_mb="$MIN_FREE_DISK_MB"
  if [[ "$SELECTED_SIZE" =~ ^[0-9]+$ ]] && (( SELECTED_SIZE > 0 )); then
    local archive_mb=$(( (SELECTED_SIZE * 3) / 1048576 + 20 ))
    (( archive_mb > req_mb )) && req_mb="$archive_mb"
  fi
  check_disk_space "$INSTALL_DIR" "$req_mb"
  check_disk_space "${TMPDIR:-/tmp}" "$req_mb"

  TEMP_DIR="$(mktemp -d)"
  chmod 700 "$TEMP_DIR"

  local archive_path="${TEMP_DIR}/${SELECTED_NAME}"
  download_github_asset "$SELECTED_URL" "$SELECTED_API_URL" "$archive_path" "$SELECTED_NAME"
  verify_asset_checksum "$archive_path"

  local extracted_bin
  extracted_bin="$(extract_binary "$archive_path" "${TEMP_DIR}/extract")"

  ensure_user_and_dirs
  install_binary_atomic "$extracted_bin"

  if [[ "$NO_SERVICE" -eq 0 ]]; then
    register_service
    if [[ "$NO_START" -eq 0 && "$INIT_SYSTEM" != "none" ]]; then
      log "正在启动/重启 ${APP_NAME} 服务..."
      if ! start_or_restart_service || ! wait_for_service_healthy; then
        warn "${APP_NAME} 启动或健康检查未通过！"
        show_recent_logs_on_failure
        if [[ "$BACKUP_CREATED" -eq 1 && -f "$BACKUP_PATH" ]]; then
          warn "正在自动回滚到上一版本 ${UPGRADED_FROM:-backup}..."
          rollback_binary_and_service
        fi
        die "安装/升级失败。"
      fi
      ok "${APP_NAME} 服务已启动并通过健康检查。"
    fi
  fi

  write_version_stamp "$RESOLVED_TAG"
  print_install_summary
}

do_uninstall() {
  require_root
  acquire_lock

  if [[ "$PURGE" -eq 1 ]]; then
    assert_safe_purge_dir "$CONFIG_DIR"
    assert_safe_purge_dir "$DATA_DIR"
    assert_safe_purge_dir "$LOG_DIR"
    confirm_action "将永久删除 ${CONFIG_DIR}、${DATA_DIR}、${LOG_DIR} 内的全部配置与数据，是否继续？" \
      || { log "已取消卸载。"; return 0; }
  fi

  case "$INIT_SYSTEM" in
    systemd)
      if [[ -f "$SERVICE_FILE" ]]; then
        systemctl stop "$APP_NAME" >/dev/null 2>&1 || true
        systemctl disable "$APP_NAME" >/dev/null 2>&1 || true
        rm -f -- "$SERVICE_FILE"
        systemctl daemon-reload
        ok "已停止并移除 systemd 服务"
      fi
      ;;
    openrc)
      if [[ -f "$OPENRC_FILE" ]]; then
        rc-service "$APP_NAME" stop >/dev/null 2>&1 || true
        rc-update del "$APP_NAME" default >/dev/null 2>&1 || true
        rm -f -- "$OPENRC_FILE"
        ok "已停止并移除 OpenRC 服务"
      fi
      ;;
  esac

  rm -f -- "$BIN_PATH" "$BACKUP_PATH" "$LOGROTATE_FILE"
  ok "已移除二进制文件: ${BIN_PATH}"

  if [[ "$PURGE" -eq 1 ]]; then
    rm -rf -- "$CONFIG_DIR" "$DATA_DIR" "$LOG_DIR"
    ok "已彻底清理目录: ${CONFIG_DIR} / ${DATA_DIR} / ${LOG_DIR}"
  else
    log "已保留配置与数据目录（如需彻底删除请加上 --purge）: ${CONFIG_DIR} / ${DATA_DIR} / ${LOG_DIR}"
  fi
}

do_service_ctl() {
  local op="$1"
  case "$op" in
    status)
      local ver
      ver="$(read_installed_version)"
      [[ -n "$ver" ]] && log "当前记录版本: ${ver}"
      case "$INIT_SYSTEM" in
        systemd) systemctl status "$APP_NAME" --no-pager ;;
        openrc)  rc-service "$APP_NAME" status ;;
        none)    die "未检测到 systemd 或 OpenRC" ;;
      esac
      ;;
    logs)
      if [[ "$LOG_MODE" == "file" && -f "$LOG_OUT_FILE" ]]; then
        tail -n 100 -f "$LOG_OUT_FILE" "$LOG_ERR_FILE" 2>/dev/null || tail -n 100 -f "$LOG_OUT_FILE"
      elif [[ "$INIT_SYSTEM" == "systemd" ]]; then
        journalctl -u "$APP_NAME" -n 100 -f
      else
        die "无法确定日志位置（LOG_MODE=${LOG_MODE}, init=${INIT_SYSTEM}）"
      fi
      ;;
    start|stop|restart)
      require_root
      case "$INIT_SYSTEM" in
        systemd) systemctl "$op" "$APP_NAME" ;;
        openrc)  rc-service "$APP_NAME" "$op" ;;
        none)    die "未检测到 systemd 或 OpenRC" ;;
      esac
      ok "已执行 ${op} ${APP_NAME}"
      ;;
  esac
}

main() {
  parse_args "$@"
  detect_init

  case "$ACTION" in
    install)   do_install ;;
    rollback)  require_root; acquire_lock; rollback_binary_and_service ;;
    check)     do_check ;;
    uninstall) do_uninstall ;;
    status|logs|start|stop|restart) do_service_ctl "$ACTION" ;;
  esac
}

main "$@"
