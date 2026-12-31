#!/usr/bin/env bash
# origin-allow-cloudflare.sh
#
# 源站防火墙：只接受 Cloudflare 回源的入站连接，其它来源直连 80/443 一律丢弃。
# 目的：防止爬虫 / 攻击者绕过 Cloudflare 直连源站 IP，让 WAF、限速、机器人拦截真正生效。
#
# 用法（服务器上，root）：
#   bash origin-allow-cloudflare.sh                          # 预演：只打印将执行的规则，不改动任何东西
#   bash origin-allow-cloudflare.sh --apply                  # 立即生效
#   bash origin-allow-cloudflare.sh --apply --install-timer  # 生效 + 开机自启 + 每日自动更新 Cloudflare IP 段
#   bash origin-allow-cloudflare.sh --reset                  # 移除本脚本加的规则（恢复默认放行）
#
# 说明：
# - Docker 发布端口（80/443）会绕过 ufw（Docker 直接在 nat/filter 里放行），
#   所以这里操作的是 DOCKER-USER 链——它在 Docker 自己的放行规则之前执行。
# - 规则只作用于「从公网网卡进入」的转发流量（-i 公网网卡），
#   容器出站（连 Neon / SMTP / 抓取图片）与容器之间（caddy -> app）的流量不受影响。
# - SSH(22) 属于本机 INPUT 链，不受本脚本影响，执行后不会失联。
# - 脚本幂等：重复执行只会重建 CF_ORIGIN 链，不会叠加规则。

set -uo pipefail

CHAIN="CF_ORIGIN"
JUMP_COMMENT="cf-origin-jump"
CF_V4_URL="https://www.cloudflare.com/ips-v4"
CF_V6_URL="https://www.cloudflare.com/ips-v6"
TIMER_NAME="cf-origin-firewall"
INSTALL_PATH="/usr/local/sbin/cf-origin-firewall.sh"

APPLY=0
RESET=0
INSTALL_TIMER=0
QUIET=0

for arg in "$@"; do
  case "$arg" in
    --apply) APPLY=1 ;;
    --reset) RESET=1 ;;
    --install-timer) INSTALL_TIMER=1 ;;
    --quiet) QUIET=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

log() { [ "$QUIET" -eq 1 ] || printf '[%s] %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() { echo "错误：$*" >&2; exit 1; }

# 预演模式下只打印命令；--apply 才真正执行
run() {
  if [ "$APPLY" -eq 1 ]; then
    "$@" || die "执行失败: $*"
  else
    echo "+ $*"
  fi
}

[ "$APPLY" -eq 1 ] && [ "$(id -u)" -ne 0 ] && die "需要 root 权限（sudo bash $0 --apply）"

# 公网网卡：默认路由对应的设备（Vultr 常见 eth0 / ens3 / enp0s3）
detect_wan() {
  local dev
  dev="$(ip route show default 2>/dev/null | awk '/^default/{print $5; exit}')"
  if [ -z "${dev:-}" ] && command -v ip >/dev/null 2>&1; then
    dev="$(ip -o link show up 2>/dev/null | awk -F': ' '{print $2}' | grep -Ev '^(lo|docker0|br-|veth)' | head -1)"
  fi
  echo "${dev:-eth0}"
}

fetch_ranges() {
  local url="$1"
  curl -fsSL --max-time 20 --retry 2 "$url" 2>/dev/null | grep -E '^[0-9a-fA-F:.]+/[0-9]+$' || true
}

# 删除 DOCKER-USER 里带本脚本注释的跳转规则（不依赖网卡名，防止网卡改名后残留）
delete_jumps() {
  local ipt="$1" line spec
  command -v "$ipt" >/dev/null 2>&1 || return 0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    spec="${line/#-A DOCKER-USER/-D DOCKER-USER}"
    # shellcheck disable=SC2086
    $ipt $spec || true
  done < <($ipt -S DOCKER-USER 2>/dev/null | grep -- "$JUMP_COMMENT" || true)
}

apply_family() {
  local ipt="$1" cidrs="$2" wan="$3" label="$4"

  command -v "$ipt" >/dev/null 2>&1 || { log "$label: 未安装，跳过"; return 0; }
  $ipt -nL DOCKER-USER >/dev/null 2>&1 || { log "$label: 未找到 DOCKER-USER 链（Docker 未运行？），跳过"; return 0; }

  # 重建专用链
  if $ipt -nL "$CHAIN" >/dev/null 2>&1; then
    run $ipt -F "$CHAIN"
  else
    run $ipt -N "$CHAIN"
  fi

  # 1) 已建立连接放行（Cloudflare 长连接复用 / 回包）
  run $ipt -A "$CHAIN" -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
  # 2) Cloudflare 回源网段放行
  local n=0
  for cidr in $cidrs; do
    run $ipt -A "$CHAIN" -s "$cidr" -j RETURN
    n=$((n + 1))
  done
  # 3) 其余来源一律丢弃
  run $ipt -A "$CHAIN" -j DROP

  # 跳转规则只匹配「从公网网卡进入」的流量，容器出站不受影响
  delete_jumps "$ipt"
  if [ "$APPLY" -eq 1 ]; then
    $ipt -I DOCKER-USER 1 -i "$wan" -m comment --comment "$JUMP_COMMENT" -j "$CHAIN" \
      || die "添加跳转规则失败（$ipt）"
  else
    echo "+ $ipt -I DOCKER-USER 1 -i $wan -m comment --comment $JUMP_COMMENT -j $CHAIN"
  fi

  log "$label: 网卡 $wan 仅放行 $n 个 Cloudflare 网段，其余来源丢弃"
}

reset_family() {
  local ipt="$1" label="$2"
  command -v "$ipt" >/dev/null 2>&1 || return 0
  $ipt -nL DOCKER-USER >/dev/null 2>&1 || return 0
  delete_jumps "$ipt"
  $ipt -F "$CHAIN" >/dev/null 2>&1 || true
  $ipt -X "$CHAIN" >/dev/null 2>&1 || true
  log "$label: 已移除源站限制规则"
}

install_timer() {
  [ "$APPLY" -eq 1 ] || { echo "+ 安装 systemd 定时器（需 --apply）"; return 0; }

  install -m 0755 "$0" "$INSTALL_PATH"

  cat > "/etc/systemd/system/${TIMER_NAME}.service" <<EOF
[Unit]
Description=Restrict origin firewall to Cloudflare IP ranges
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=${INSTALL_PATH} --apply --quiet
EOF

  cat > "/etc/systemd/system/${TIMER_NAME}.timer" <<EOF
[Unit]
Description=Refresh Cloudflare origin allowlist daily

[Timer]
OnBootSec=2min
OnCalendar=*-*-* 04:17:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now "${TIMER_NAME}.timer"
  log "已安装 ${TIMER_NAME}.timer：开机 2 分钟后执行，并每天 04:17 更新 Cloudflare 网段"
}

# ---------- 主流程 ----------

if [ "$RESET" -eq 1 ]; then
  reset_family iptables "IPv4"
  reset_family ip6tables "IPv6"
  exit 0
fi

# 先取到网段再动规则：取不到就退出，避免把自己锁死
CF_V4="$(fetch_ranges "$CF_V4_URL")"
CF_V6="$(fetch_ranges "$CF_V6_URL")"
[ -n "$CF_V4" ] || die "无法获取 Cloudflare IPv4 网段（$CF_V4_URL），未做任何改动"

WAN="$(detect_wan)"
log "公网网卡：$WAN"
log "获取 Cloudflare 网段：IPv4 $(echo "$CF_V4" | wc -l) 条，IPv6 $(echo "$CF_V6" | wc -l) 条"

apply_family iptables "$CF_V4" "$WAN" "IPv4"
if [ -n "$CF_V6" ]; then
  apply_family ip6tables "$CF_V6" "$WAN" "IPv6"
fi

[ "$INSTALL_TIMER" -eq 1 ] && install_timer

if [ "$APPLY" -eq 1 ]; then
  log "完成。自检：iptables -S DOCKER-USER | head; iptables -S $CHAIN | head"
  log "外部验证：直连 http://<源站IP> 应超时，https://mrobom.com 应正常返回 200"
else
  log "以上为预演。确认无误后执行：sudo bash $0 --apply --install-timer"
fi
