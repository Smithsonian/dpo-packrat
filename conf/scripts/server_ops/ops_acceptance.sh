#!/bin/bash
#
# ops_acceptance.sh - Packrat box acceptance check (read-only)
#
# The on-box half of the acceptance checklist: proves a box is ready to serve
# (or keep serving) an environment. Nothing is mutated. Pair it with the
# application check, conf/scripts/acceptance/app_acceptance.js, which drives
# the site the way a user does.
#
# Usage:
#   ./ops_acceptance.sh <env>                     # health + cutover checks + data counts
#   ./ops_acceptance.sh <env> --snapshot FILE     # also save the data counts to FILE
#   ./ops_acceptance.sh --compare OLD NEW         # compare two snapshots (parity)
#
# Sections:
#   Health    the ops_health.sh roll-up (hardware, network, mounts, disk,
#             nginx, MariaDB, containers, Solr cores, heartbeat)
#   Cutover   SELinux enforcing with no denials, app ports bound to loopback
#             only, firewall (8080 and app ports closed), the site answering
#             through local nginx, certificate expiry, maintenance flag, latest
#             DB backup age, binary logging, Zabbix agent, deployed release
#   Data      exact row counts of the core tables, high-water ids of the two
#             append-only tables, and Solr document counts per core
#
# Tunables (sibling .env or the environment):
#   ACCEPT_SITE_HOST      site name answered by nginx (prod: packrat.si.edu,
#                         staging: packrat-test.si.edu)
#   ACCEPT_SITE_PORT      nginx port for the env (prod 443, staging 8443)
#   ACCEPT_BACKUP_DIR     where the daily dumps land (default: the ops_database
#                         default, /3ddigip01/Packrat/Backups/Database)
#   ACCEPT_BACKUP_MAX_H   newest dump must be younger than this (default 26)
#   ACCEPT_CERT_WARN_D    certificate days-left WARN threshold (default 30)
#   ACCEPT_SELINUX_IGNORE regex of host-agent process names whose AVC denials are
#                         reported but not counted (default: SentinelOne + rhsmcertd)
#
# Exit code: 0 OK, 1 WARN, 2 FAIL (snapshot comparison: 0 equal, 1 only high-water ids grew, 2 differ).
#

set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_SCRIPT_NAME="ops_acceptance.sh"

# shellcheck source=lib/common.sh
source "$HERE/lib/common.sh"
# shellcheck source=lib/credentials.sh
source "$HERE/lib/credentials.sh"
# shellcheck source=lib/health_checks.sh
source "$HERE/lib/health_checks.sh"

init_traps

ACCEPT_BACKUP_DIR="${ACCEPT_BACKUP_DIR:-${DEFAULT_BACKUP_DIR:-/3ddigip01/Packrat/Backups/Database}}"
ACCEPT_BACKUP_MAX_H="${ACCEPT_BACKUP_MAX_H:-26}"
ACCEPT_CERT_WARN_D="${ACCEPT_CERT_WARN_D:-30}"
ACCEPT_SELINUX_IGNORE="${ACCEPT_SELINUX_IGNORE:-s1-.*|sentinelone.*|rhsmcertd.*}"

# Core tables counted exactly; append-only tables (hundreds of millions of rows)
# are compared by their high-water id, which is instant and moves on every write.
ACCEPT_COUNT_TABLES="Unit Project Subject Item CaptureData Model Scene SystemObject SystemObjectXref SystemObjectVersion Asset AssetVersion Identifier User Workflow WorkflowStep JobRun License LicenseAssignment ModelSceneXref"
ACCEPT_HWM_TABLES="Metadata:idMetadata Audit:idAudit"

APP_ENV_FILE=""
SNAPSHOT_LINES=()

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# app_var NAME - a non-secret value (ports) from the env's application .env.
app_var() {
    [[ -n "$APP_ENV_FILE" && -f "$APP_ENV_FILE" ]] || return 1
    read_env_var "$1" "$APP_ENV_FILE" 2>/dev/null
}

resolve_env_settings() {
    local env="$1"
    if [[ "$env" == "prod" ]]; then
        APP_ENV_FILE="$PROD_ENV_FILE"
        ACCEPT_SITE_HOST="${ACCEPT_SITE_HOST:-packrat.si.edu}"
        ACCEPT_SITE_PORT="${ACCEPT_SITE_PORT:-443}"
    else
        APP_ENV_FILE="$STAGING_ENV_FILE"
        ACCEPT_SITE_HOST="${ACCEPT_SITE_HOST:-packrat-test.si.edu}"
        ACCEPT_SITE_PORT="${ACCEPT_SITE_PORT:-8443}"
    fi
    local port
    port=$(app_var PACKRAT_SERVER_PORT) && HEALTH_SERVER_PORT="$port"
    port=$(app_var PACKRAT_SOLR_PORT)   && HEALTH_SOLR_PORT="$port"
}

# ---------------------------------------------------------------------------
# Cutover checks
# ---------------------------------------------------------------------------

ac_check_selinux() {
    if ! command -v getenforce >/dev/null 2>&1; then hc_report SELINUX SKIP "getenforce unavailable"; return 0; fi
    local mode denials="?" ignored=0 ignored_by="" culprits="" comms
    mode=$(getenforce 2>/dev/null || echo unknown)
    if command -v ausearch >/dev/null 2>&1 && [[ $EUID -eq 0 ]]; then
        # Denials from host agents outside the Packrat stack (endpoint security, subscription
        # manager) are reported separately; they belong to the box owner, not the app.
        comms=$(ausearch -m AVC,USER_AVC -ts today -i 2>/dev/null | grep -E 'type=(AVC|USER_AVC)' | grep -o 'comm=[^ ]*' | cut -d= -f2 | tr -d '"' || true)
        denials=0
        if [[ -n "$comms" ]]; then
            denials=$(grep -cvE "^(${ACCEPT_SELINUX_IGNORE})$" <<< "$comms" || true)
            ignored=$(grep -cE "^(${ACCEPT_SELINUX_IGNORE})$" <<< "$comms" || true)
            ignored_by=$(grep -E "^(${ACCEPT_SELINUX_IGNORE})$" <<< "$comms" | sort -u | tr '\n' ' ' || true)
            culprits=$(grep -vE "^(${ACCEPT_SELINUX_IGNORE})$" <<< "$comms" | sort | uniq -c | sort -rn | head -5 | awk '{printf "%s(%s) ", $2, $1}' || true)
        fi
    fi
    local note="AVC denials today: $denials"
    [[ -n "$culprits" ]] && note+=" from ${culprits% }"
    [[ "$ignored" -gt 0 ]] && note+="; $ignored from host agents ignored (${ignored_by% })"
    [[ "$denials" == "?" ]] && note="AVC log not readable (run as root)"
    if [[ "$mode" != "Enforcing" ]]; then
        hc_report SELINUX WARN "$mode; $note"
    elif [[ "$denials" =~ ^[0-9]+$ && "$denials" -gt 0 ]]; then
        hc_report SELINUX FAIL "Enforcing but $note (ausearch -m AVC -ts today)"
    else
        hc_report SELINUX PASS "Enforcing; $note"
    fi
}

# Docker-published ports bypass firewalld, so the only protection for the app
# ports is binding them to the host loopback. The native MariaDB listens on all
# interfaces so the containers can reach it; firewalld guards it instead (see
# ac_check_firewall).
ac_check_exposure() {
    if ! command -v ss >/dev/null 2>&1; then hc_report EXPOSURE SKIP "ss unavailable"; return 0; fi
    local ports="" name p listeners exposed="" checked=""
    for name in PACKRAT_CLIENT_PORT PACKRAT_SERVER_PORT PACKRAT_SOLR_PORT; do
        p=$(app_var "$name") && ports+="$p "
    done
    ports+="9229"
    listeners=$(ss -tlnH 2>/dev/null | awk '{print $4}')
    for p in $ports; do
        checked+="$p "
        while IFS= read -r addr; do
            [[ -z "$addr" ]] && continue
            case "$addr" in
                127.*:"$p"|"[::1]:$p") ;;
                *:"$p") exposed+="$addr " ;;
            esac
        done <<< "$listeners"
    done
    if [[ -n "$exposed" ]]; then
        hc_report EXPOSURE FAIL "app port(s) on a public address: ${exposed% }"
    else
        hc_report EXPOSURE PASS "ports ${checked% } loopback-only or closed"
    fi
}

ac_check_firewall() {
    if ! command -v firewall-cmd >/dev/null 2>&1; then hc_report FIREWALL SKIP "firewall-cmd unavailable"; return 0; fi
    local state
    state=$(firewall-cmd --state 2>/dev/null || true)
    if [[ "$state" != "running" ]]; then
        if [[ -z "$state" ]]; then hc_report FIREWALL SKIP "firewalld not readable (run as root)"; else hc_report FIREWALL FAIL "firewalld $state"; fi
        return 0
    fi
    local zones zone open="" p bad=""
    zones=$(firewall-cmd --get-active-zones 2>/dev/null | grep -v '^[[:space:]]' || true)
    for zone in $zones; do
        open+="$(firewall-cmd --zone="$zone" --list-ports 2>/dev/null) "
        open+="$(firewall-cmd --zone="$zone" --list-services 2>/dev/null) "
    done
    open=$(echo "$open" | tr ' ' '\n' | grep -v '^$' | sort -u | tr '\n' ' ')
    for p in 8080 3306 $(app_var PACKRAT_CLIENT_PORT) $(app_var PACKRAT_SERVER_PORT) $(app_var PACKRAT_SOLR_PORT) 9229; do
        [[ " $open " == *" $p/tcp "* ]] && bad+="$p "
    done
    [[ " $open " == *" http-alt "* ]] && bad+="http-alt(8080) "
    if [[ -n "$bad" ]]; then
        hc_report FIREWALL FAIL "open but must be closed: ${bad% } (open: ${open% })"
    else
        hc_report FIREWALL PASS "running; open: ${open% }"
    fi
}

ac_check_site() {
    if ! command -v curl >/dev/null 2>&1; then hc_report SITE SKIP "curl unavailable"; return 0; fi
    local base="https://${ACCEPT_SITE_HOST}:${ACCEPT_SITE_PORT}"
    local resolve="${ACCEPT_SITE_HOST}:${ACCEPT_SITE_PORT}:127.0.0.1"
    local out code body
    out=$(curl -sk --max-time "$HEALTH_CONNECT_TIMEOUT" --resolve "$resolve" -w $'\n%{http_code}' "$base/server/heartbeat" 2>/dev/null || true)
    code="${out##*$'\n'}"; body="${out%$'\n'*}"
    if [[ "$code" == "503" ]]; then
        hc_report SITE FAIL "$ACCEPT_SITE_HOST:$ACCEPT_SITE_PORT answers 503 (maintenance page on)"
    elif [[ "$code" == "200" && "$body" == *Success* ]]; then
        local client
        client=$(curl -sk --max-time "$HEALTH_CONNECT_TIMEOUT" --resolve "$resolve" -o /dev/null -w '%{http_code}' "$base/" 2>/dev/null || true)
        if [[ "$client" == "200" ]]; then
            hc_report SITE PASS "nginx -> client + server ok ($ACCEPT_SITE_HOST:$ACCEPT_SITE_PORT)"
        else
            hc_report SITE FAIL "server ok but client page http ${client:-?}"
        fi
    else
        hc_report SITE FAIL "server through nginx: http ${code:-no response}"
    fi
    local trusted
    trusted=$(curl -s --max-time "$HEALTH_CONNECT_TIMEOUT" --resolve "$resolve" -o /dev/null -w '%{ssl_verify_result}' "$base/" 2>/dev/null || echo 1)
    if [[ "$trusted" == "0" ]]; then
        hc_report TLS-TRUST PASS "certificate chain trusted for $ACCEPT_SITE_HOST"
    else
        hc_report TLS-TRUST WARN "certificate not trusted by this host's CA store (verify code ${trusted:-?})"
    fi
}

ac_check_cert() {
    local cert="/etc/pki/tls/certs/${ACCEPT_SITE_HOST}.cert"
    if ! command -v openssl >/dev/null 2>&1; then hc_report CERT SKIP "openssl unavailable"; return 0; fi
    if [[ ! -r "$cert" ]]; then hc_report CERT SKIP "$cert not readable"; return 0; fi
    local end end_epoch days
    end=$(openssl x509 -enddate -noout -in "$cert" 2>/dev/null | cut -d= -f2)
    end_epoch=$(date -d "$end" +%s 2>/dev/null || echo 0)
    days=$(( (end_epoch - $(date +%s)) / 86400 ))
    if [[ "$days" -lt 7 ]]; then
        hc_report CERT FAIL "$ACCEPT_SITE_HOST expires $end ($days days)"
    elif [[ "$days" -lt "$ACCEPT_CERT_WARN_D" ]]; then
        hc_report CERT WARN "$ACCEPT_SITE_HOST expires $end ($days days)"
    else
        hc_report CERT PASS "$ACCEPT_SITE_HOST valid $days more days"
    fi
}

# Containers reach the network (DNS, LDAP, EDAN, Cook) only through the host's IPv4
# forwarding. A hardened baseline can pin it to 0 in /etc/sysctl.conf and re-apply it.
ac_check_ipforward() {
    local live persisted
    live=$(sysctl -n net.ipv4.ip_forward 2>/dev/null || echo "?")
    persisted=$(grep -hE '^[[:space:]]*net\.ipv4\.ip_forward[[:space:]]*=' /etc/sysctl.d/*.conf /etc/sysctl.conf 2>/dev/null | tail -1 | awk -F= '{gsub(/[[:space:]]/,"",$2); print $2}')
    if [[ "$live" != "1" ]]; then
        hc_report IPFORWARD FAIL "net.ipv4.ip_forward=$live: containers have no egress (sysctl -w net.ipv4.ip_forward=1)"
    elif [[ "$persisted" == "0" ]]; then
        hc_report IPFORWARD WARN "on now, but the host config sets 0: reverts on reboot or the next baseline run"
    else
        hc_report IPFORWARD PASS "on (persisted: ${persisted:-not pinned})"
    fi
}

ac_check_flags() {
    local notes=""
    [[ -f /etc/nginx/maintenance.on ]] && notes+="maintenance.on "
    [[ -f /etc/nginx/staging-canary.on ]] && notes+="staging-canary.on "
    [[ -f /etc/nginx/prod-swap-test.on ]] && notes+="prod-swap-test.on "
    [[ -f /etc/nginx/prod-swap.on ]] && notes+="prod-swap.on(traffic-on-new-box) "
    if [[ "$notes" == *maintenance.on* ]]; then
        hc_report NGINX-FLAGS WARN "present: ${notes% } (users get the maintenance page)"
    elif [[ -n "$notes" ]]; then
        hc_report NGINX-FLAGS PASS "present: ${notes% }"
    else
        hc_report NGINX-FLAGS PASS "no maintenance or canary flag"
    fi
}

ac_check_backup() {
    local db="$1"
    if [[ ! -d "$ACCEPT_BACKUP_DIR" ]]; then hc_report BACKUP FAIL "backup dir missing: $ACCEPT_BACKUP_DIR"; return 0; fi
    local newest
    newest=$(find "$ACCEPT_BACKUP_DIR" -maxdepth 1 -type f \( -name "${db}.*.sql" -o -name "${db}.*.sql.zip" \) -printf '%T@ %f\n' 2>/dev/null | sort -n | tail -1)
    if [[ -z "$newest" ]]; then hc_report BACKUP FAIL "no ${db} dump in $ACCEPT_BACKUP_DIR"; return 0; fi
    local age_h=$(( ( $(date +%s) - ${newest%%.*} ) / 3600 ))
    if [[ "$age_h" -lt "$ACCEPT_BACKUP_MAX_H" ]]; then
        hc_report BACKUP PASS "newest ${newest#* } (${age_h}h old)"
    else
        hc_report BACKUP FAIL "newest ${newest#* } is ${age_h}h old (limit ${ACCEPT_BACKUP_MAX_H}h)"
    fi
}

ac_check_binlog() {
    local row
    row=$(mysql_exec "SELECT @@log_bin, @@binlog_format" 2>/dev/null || true)
    if [[ -z "$row" ]]; then hc_report BINLOG SKIP "could not query MariaDB"; return 0; fi
    local log_bin fmt
    read -r log_bin fmt <<< "$row"
    if [[ "$log_bin" == "1" && "$fmt" == "ROW" ]]; then
        hc_report BINLOG PASS "binary logging on (ROW): point-in-time recovery available"
    else
        hc_report BINLOG FAIL "log_bin=$log_bin binlog_format=$fmt (PITR needs log_bin=1, ROW)"
    fi
}

ac_check_zabbix() {
    if ! command -v systemctl >/dev/null 2>&1; then hc_report ZABBIX SKIP "systemctl unavailable"; return 0; fi
    local unit
    for unit in zabbix-agent2 zabbix-agent; do
        if [[ "$(systemctl is-active "$unit" 2>/dev/null)" == "active" ]]; then
            hc_report ZABBIX PASS "$unit active"; return 0
        fi
    done
    hc_report ZABBIX WARN "no zabbix agent active"
}

ac_check_release() {
    local root="$1" rel
    if [[ ! -d "$root/.git" ]]; then hc_report RELEASE SKIP "no git checkout at $root"; return 0; fi
    rel=$(git -C "$root" describe --tags --always --dirty 2>/dev/null || true)
    local branch
    branch=$(git -C "$root" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
    if [[ "$rel" == *-dirty ]]; then
        hc_report RELEASE WARN "$rel on $branch (local changes in the deploy checkout)"
    else
        hc_report RELEASE PASS "${rel:-unknown} on ${branch:-?}"
    fi
}

# ---------------------------------------------------------------------------
# Data counts
# ---------------------------------------------------------------------------

snap() { SNAPSHOT_LINES+=("$1=$2"); }

ac_data_counts() {
    local sql="" t first=1 spec col
    for t in $ACCEPT_COUNT_TABLES; do
        (( first )) || sql+=" UNION ALL "
        sql+="SELECT '$t', COUNT(*) FROM \`$t\`"
        first=0
    done
    for spec in $ACCEPT_HWM_TABLES; do
        t="${spec%%:*}"; col="${spec##*:}"
        sql+=" UNION ALL SELECT '$t.max', COALESCE(MAX(\`$col\`),0) FROM \`$t\`"
    done
    local out
    if ! out=$(mysql_exec "$sql" 2>&1); then
        hc_report DB-COUNTS FAIL "count query failed: ${out:0:120}"
        return 0
    fi
    local name value line="" n=0
    while IFS=$'\t' read -r name value; do
        [[ -z "$name" ]] && continue
        snap "db.$name" "$value"
        line+="$name=$value "; n=$((n+1))
    done <<< "$out"
    hc_report DB-COUNTS PASS "$n values from $DB_NAME"
    [[ "$HEALTH_QUIET" == 1 ]] || echo "${line% }" | fold -s -w 100 | sed 's/^/                          /'

    local core found
    if ! command -v curl >/dev/null 2>&1; then hc_report SOLR-DOCS SKIP "curl unavailable"; return 0; fi
    for core in packrat packratMeta; do
        found=$(curl -s --max-time "$HEALTH_CONNECT_TIMEOUT" "http://127.0.0.1:${HEALTH_SOLR_PORT}/solr/${core}/select?q=*:*&rows=0&wt=json" 2>/dev/null \
            | grep -o '"numFound":[0-9]*' | head -1 | cut -d: -f2)
        if [[ -n "$found" ]]; then
            snap "solr.$core" "$found"
            hc_report SOLR-DOCS PASS "$core: $found documents"
        else
            hc_report SOLR-DOCS FAIL "$core: no answer on :${HEALTH_SOLR_PORT}"
        fi
    done
}

# ---------------------------------------------------------------------------
# Snapshot comparison
# ---------------------------------------------------------------------------

op_compare() {
    local a="$1" b="$2"
    [[ -r "$a" && -r "$b" ]] || { err "cannot read $a or $b"; return 2; }
    banner "PACKRAT DATA PARITY"
    echo "Old: $a"
    echo "New: $b"
    echo ""
    hc_reset
    local key va vb
    while IFS='=' read -r key va; do
        [[ -z "$key" || "$key" == \#* ]] && continue
        vb=$(grep -E "^${key//./\\.}=" "$b" | head -1 | cut -d= -f2)
        if [[ -z "$vb" ]]; then
            hc_report "$key" FAIL "$va -> (missing)"
        elif [[ "$va" == "$vb" ]]; then
            hc_report "$key" PASS "$va"
        elif [[ "$key" == *.max && "$va" =~ ^[0-9]+$ && "$vb" =~ ^[0-9]+$ && "$vb" -gt "$va" ]]; then
            # High-water ids only grow: a rise is activity between the snapshots, a drop is lost rows.
            hc_report "$key" WARN "$va -> $vb (+$(( vb - va )) written between snapshots)"
        else
            hc_report "$key" FAIL "$va -> $vb ($(( vb - va )))"
        fi
    done < "$a"
    hc_summary "PARITY"
    return "$HC_WORST"
}

# ---------------------------------------------------------------------------
# The run
# ---------------------------------------------------------------------------

op_run() {
    local env="$1" snapshot="${2:-}"
    OPS_CURRENT_OP="acceptance"
    banner "PACKRAT ACCEPTANCE ($ENV_LABEL)"
    echo "Host: $(hostname -f 2>/dev/null || hostname)   $(date '+%Y-%m-%d %H:%M:%S %Z')"
    resolve_env_settings "$env"
    hc_reset

    echo ""; echo "== Health =="
    hc_check_bmc; hc_check_raid; hc_check_sensors
    hc_check_links; hc_check_bonds; hc_check_routes; hc_check_egress; hc_check_mounts
    hc_check_disk; hc_check_nginx; hc_check_db
    hc_check_containers "$env"; hc_check_solr; hc_check_heartbeat

    local have_db=0
    if load_credentials >/dev/null 2>&1; then have_db=1; fi

    echo ""; echo "== Cutover =="
    ac_check_selinux
    ac_check_exposure
    ac_check_firewall
    ac_check_ipforward
    ac_check_site
    ac_check_cert
    ac_check_flags
    if (( have_db )); then
        ac_check_backup "$DB_NAME"
        ac_check_binlog
    else
        hc_report BACKUP SKIP "no DB credentials for $env"
        hc_report BINLOG SKIP "no DB credentials for $env"
    fi
    ac_check_zabbix
    ac_check_release "${CODE_ROOT:-}"

    echo ""; echo "== Data =="
    if (( have_db )); then
        ac_data_counts
    else
        hc_report DB-COUNTS SKIP "no DB credentials for $env"
    fi

    if [[ -n "$snapshot" ]]; then
        {
            echo "# packrat acceptance snapshot: $(hostname -f 2>/dev/null || hostname) $env $(date -u +%Y-%m-%dT%H:%M:%SZ)"
            printf '%s\n' "${SNAPSHOT_LINES[@]}"
        } > "$snapshot" && echo "" && echo "Snapshot written: $snapshot"
    fi

    hc_summary "ACCEPT"
    return $?
}

print_help() { sed -n '2,36p' "$0"; }

ENV_ARG=""; SNAPSHOT=""; COMPARE=()
while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help) print_help; exit 0 ;;
        -q|--quiet) export HEALTH_QUIET=1 ;;
        --snapshot) SNAPSHOT="${2:-}"; shift ;;
        --compare) COMPARE=("${2:-}" "${3:-}"); shift 2 ;;
        *)
            if [[ -z "$ENV_ARG" ]]; then ENV_ARG="$1"
            else err "unexpected arg: $1"; exit 1; fi
            ;;
    esac
    shift
done

if [[ ${#COMPARE[@]} -gt 0 ]]; then
    op_compare "${COMPARE[0]}" "${COMPARE[1]}"
    exit $?
fi

if [[ -z "$ENV_ARG" ]]; then
    select_env_interactive
elif ! normalize_env "$ENV_ARG"; then
    exit 1
fi

op_run "$ENVIRONMENT" "$SNAPSHOT"; rc=$?
case "$rc" in
    0) status="OK" ;;
    1) status="WARN" ;;
    *) status="FAIL" ;;
esac
print_summary "$status"
exit "$rc"
