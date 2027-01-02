#!/usr/bin/env bash
# Route packrat.si.edu from the old box to the new box (flag-file driven; no nginx reload for on/off).
#
#   ops_prod_swap.sh status             print the current state
#   ops_prod_swap.sh test-on            sessions carrying the secret prod_swap cookie go to the new box;
#                                       everyone else stays on the old box (pre-flip check)
#   ops_prod_swap.sh test-off           end the cookie test
#   ops_prod_swap.sh on [--yes]         THE CUTOVER: every request goes to the new box
#   ops_prod_swap.sh off                every request back to the old box (failback routing)
#   ops_prod_swap.sh rotate <token>     set a new test-cookie token, validate, and reload
#
# Run on the OLD box only. The flags are plain files nginx tests per request, so on/off take effect
# immediately. test-on and on first confirm the new box answers through its real certificate; use
# --force to skip that check.
set -euo pipefail

NEWBOX_IP="160.111.103.164"
SITE="packrat.si.edu"
FLAG_ALL="/etc/nginx/prod-swap.on"
FLAG_TEST="/etc/nginx/prod-swap-test.on"
SNIPPET="/etc/nginx/conf.d/prod-swap"

cmd="${1:-status}"
shift || true
assume_yes=false
force=false
for arg in "$@"; do
    case "$arg" in
        --yes|-y) assume_yes=true ;;
        --force)  force=true ;;
    esac
done

# The flags belong on the old box only: on the new box they would proxy the site to itself.
refuse_on_newbox() {
    if ip -4 -o addr show 2>/dev/null | grep -q " ${NEWBOX_IP}/"; then
        echo "this is the new box (${NEWBOX_IP}); the swap flags belong on the old box only" >&2
        exit 1
    fi
}

# The swap verifies the new box's certificate, so check the same path nginx will use before routing to it.
preflight() {
    $force && { echo "preflight skipped (--force)"; return 0; }
    local out code body
    out=$(curl -s --max-time 15 --resolve "${SITE}:443:${NEWBOX_IP}" -w $'\n%{http_code}' "https://${SITE}/server/heartbeat" 2>&1 || true)
    code="${out##*$'\n'}"; body="${out%$'\n'*}"
    if [[ "$code" == "200" && "$body" == *Success* ]]; then
        echo "preflight: new box answers https://${SITE}/server/heartbeat (certificate verified)"
    else
        echo "preflight FAILED: new box heartbeat returned '${code}' (${body:0:120}); not switching" >&2
        echo "fix the new box or rerun with --force" >&2
        exit 1
    fi
}

state() {
    if [ -f "$FLAG_ALL" ]; then echo "SWAPPED — all packrat.si.edu traffic goes to the new box"
    elif [ -f "$FLAG_TEST" ]; then echo "TEST — only prod_swap-cookie sessions go to the new box"
    else echo "OFF — all traffic served by the old box"
    fi
}

case "$cmd" in
    status)
        state
        ;;
    test-on)
        refuse_on_newbox
        preflight
        touch "$FLAG_TEST"
        state
        ;;
    test-off)
        rm -f "$FLAG_TEST"
        state
        ;;
    on)
        refuse_on_newbox
        preflight
        if ! $assume_yes; then
            read -r -p "Route ALL packrat.si.edu traffic to the new box? Type 'swap' to confirm: " reply
            [[ "$reply" == "swap" ]] || { echo "cancelled"; exit 1; }
        fi
        touch "$FLAG_ALL"
        rm -f "$FLAG_TEST"
        state
        ;;
    off)
        rm -f "$FLAG_ALL" "$FLAG_TEST"
        state
        ;;
    rotate)
        token="${1:-}"
        if [ -z "$token" ]; then
            echo "usage: $0 rotate <token>" >&2
            exit 2
        fi
        # '#' is the sed delimiter and '"' terminates the token string, so disallow both.
        case "$token" in
            *'#'*|*'"'*) echo "token must not contain '#' or '\"'" >&2; exit 2 ;;
        esac
        if [ ! -f "$SNIPPET" ]; then
            echo "snippet not found: $SNIPPET" >&2
            exit 1
        fi
        cp -a "$SNIPPET" "${SNIPPET}.bak"
        sed -i -E "s#(cookie_prod_swap != \")[^\"]*(\")#\1${token}\2#" "$SNIPPET"
        restorecon "$SNIPPET" 2>/dev/null || true
        if nginx -t; then
            nginx -s reload
            rm -f "${SNIPPET}.bak"
            echo "prod_swap token rotated — prior test sessions revoked"
        else
            mv -f "${SNIPPET}.bak" "$SNIPPET"
            echo "nginx -t failed; token change reverted, no reload" >&2
            exit 1
        fi
        ;;
    *)
        echo "usage: $0 {status|test-on|test-off|on [--yes]|off|rotate <token>} [--force]" >&2
        exit 2
        ;;
esac
