#!/bin/bash
# Hypervibe - Setup CLIs (macOS)
# Opens a new Terminal.app window and installs + connects each CLI sequentially.
# Tracks per-CLI status and displays a dynamic report at the end so that
# if the user cancels a login or the install fails, the script tells them
# exactly what's still missing instead of falsely claiming success.
# The database goes through its facade (scripts/db/db.mjs) with the key from the vault: no command
# line of its provider is installed here.
# The shared clock's command line comes from its module (scripts/clock/clock.mjs tool, lot 8, step
# 8f). One that declares no sign-in is checked installed, never signed in: its key stays in the
# vault and reaches it each time it runs, and /start-hypervibe-code checks the key itself (the zone's facade).
#
# Why `npm install -g` and not `pnpm add -g` (despite the pnpm-only rule) :
# this script runs during /start-hypervibe-code, BEFORE `pnpm setup` has potentially
# been executed. At that point, `pnpm` may not be on the PATH or may install
# into a folder outside the PATH. `npm` ships with Node, so it's always available.
# Once /start-hypervibe-code is done, the other skills do use `pnpm add -g`.

SCRIPT='#!/bin/bash

# Status flags per CLI (KO = not ready, OK = installed + connected)
STATUS_FORGE=KO
STATUS_HOST=KO
STATUS_CLOCK=KO

echo ""
echo "============================================"
echo " Hypervibe - CLI installation"
echo "============================================"

# --- [1/3] the command line of the forge, as its module declares it (forge.mjs tool, lot 7, 7b) ---
FORGE_JS="__FORGE_JS__"
forge_field() { node "$FORGE_JS" tool --os darwin --field "$1" 2>/dev/null; }
FORGE_NAME="$(forge_field name)"
FORGE_RC=$?
FORGE_LABEL="$(forge_field label)"
FORGE_INSTALL="$(forge_field installCommand)"
FORGE_PAGE="$(forge_field installPage)"
FORGE_LOGIN="$(forge_field login)"
FORGE_SIGNIN="$(forge_field signInCommand)"
FORGE_CHOICES="$(forge_field choices)"
[ -n "$FORGE_LABEL" ] || FORGE_LABEL="The command line of the forge"
echo ""
if [ "$FORGE_RC" = "6" ]; then
    # A forge that names no command line (code 6, step F3): nothing is installed for it. It is
    # ready once its address and the key of the person are filed and it answers to that key, which
    # its facade says (forge.mjs status); never counted ready because nothing was to do.
    FORGE_LABEL="The forge"
    echo "=== [1/3] $FORGE_LABEL ==="
    echo "[INFO] The forge needs no command line on this machine: nothing is installed for it."
    if node "$FORGE_JS" status 2>/dev/null | grep -q "signedIn.:true"; then
        STATUS_FORGE=OK
        echo "[OK] The forge ready: its address and your key are filed, and it answers."
    else
        echo "[INFO] The address of the forge and your key are not filed yet, or it does not answer: Claude files them with you."
    fi
elif [ -z "$FORGE_NAME" ]; then
    echo "=== [1/3] $FORGE_LABEL ==="
    echo "[INFO] The command line of the forge could not be read: see the sheet of the forge."
else
    echo "=== [1/3] $FORGE_LABEL ==="
    if ! command -v "$FORGE_NAME" &>/dev/null; then
        if [ -n "$FORGE_INSTALL" ]; then
            echo "Installing..."
            $FORGE_INSTALL
        else
            echo "[INFO] To install by hand: $FORGE_PAGE"
        fi
    fi
    if ! $FORGE_LOGIN &>/dev/null; then
        echo ""
        echo "Sign-in - choose: $FORGE_CHOICES"
        $FORGE_SIGNIN
    fi
    if $FORGE_LOGIN &>/dev/null; then
        STATUS_FORGE=OK
        echo "[OK] $FORGE_LABEL ready."
    fi
fi

# --- [2/3] the command line of the host of the site, as its module declares it (host.mjs tool, 7a) ---
HOST_JS="__HOST_JS__"
host_field() { node "$HOST_JS" tool --os darwin --field "$1" 2>/dev/null; }
HOST_NAME="$(host_field name)"
HOST_RC=$?
HOST_LABEL="$(host_field label)"
HOST_INSTALL="$(host_field installCommand)"
HOST_PAGE="$(host_field installPage)"
HOST_LOGIN="$(host_field login)"
HOST_SIGNIN="$(host_field signInCommand)"
echo ""
if [ "$HOST_RC" = "6" ]; then
    HOST_LABEL="The host of the site"
    echo "=== [2/3] $HOST_LABEL ==="
    echo "[INFO] The host of the site needs no command line on this machine."
    STATUS_HOST=OK
elif [ -z "$HOST_NAME" ]; then
    HOST_LABEL="The command line of the host of the site"
    echo "=== [2/3] $HOST_LABEL ==="
    echo "[INFO] The command line of the host could not be read: see the sheet of the host."
else
    echo "=== [2/3] $HOST_LABEL ==="
    if ! command -v "$HOST_NAME" &>/dev/null; then
        if [ -n "$HOST_INSTALL" ]; then
            echo "Installing..."
            $HOST_INSTALL
        else
            echo "[INFO] To install by hand: $HOST_PAGE"
        fi
    fi
    if [ -n "$HOST_LOGIN" ] && ! $HOST_LOGIN &>/dev/null; then
        echo ""
        echo "Sign-in..."
        [ -n "$HOST_SIGNIN" ] && $HOST_SIGNIN
    fi
    if [ -z "$HOST_LOGIN" ] || $HOST_LOGIN &>/dev/null; then
        STATUS_HOST=OK
        echo "[OK] $HOST_LABEL ready."
    fi
fi

# (No command line for email: sending goes through its facade, with the key from the vault.)

# --- [3/3] the command line of the shared clock, as its module declares it (clock.mjs tool, 8f) ---
# One that declares no sign-in is checked installed, never signed in: its key comes from the vault
# each time it runs.
CLOCK_JS="__CLOCK_JS__"
clock_field() { node "$CLOCK_JS" tool --os darwin --machine --field "$1" 2>/dev/null; }
CLOCK_NAME="$(clock_field name)"
CLOCK_RC=$?
CLOCK_LABEL="$(clock_field label)"
CLOCK_INSTALL="$(clock_field installCommand)"
CLOCK_PAGE="$(clock_field installPage)"
CLOCK_CHECK="$(clock_field check)"
CLOCK_LOGIN="$(clock_field login)"
CLOCK_SIGNIN="$(clock_field signInCommand)"
echo ""
if [ "$CLOCK_RC" = "6" ]; then
    CLOCK_LABEL="The shared clock"
    echo "=== [3/3] $CLOCK_LABEL ==="
    echo "[INFO] The shared clock needs no command line on this machine."
    STATUS_CLOCK=OK
elif [ -z "$CLOCK_NAME" ]; then
    CLOCK_LABEL="The command line of the shared clock"
    echo "=== [3/3] $CLOCK_LABEL ==="
    echo "[INFO] The command line of the clock could not be read: see the sheet of the clock."
elif [ "$CLOCK_NAME" = "$FORGE_NAME" ]; then
    echo "=== [3/3] $CLOCK_LABEL ==="
    echo "[INFO] It is the command line of the forge, installed above."
    STATUS_CLOCK=$STATUS_FORGE
else
    echo "=== [3/3] $CLOCK_LABEL ==="
    if ! command -v "$CLOCK_NAME" &>/dev/null; then
        if [ -n "$CLOCK_INSTALL" ]; then
            echo "Installing..."
            $CLOCK_INSTALL
        else
            echo "[INFO] To install by hand: $CLOCK_PAGE"
        fi
    fi
    if [ -n "$CLOCK_LOGIN" ] && ! $CLOCK_LOGIN &>/dev/null; then
        echo ""
        echo "Sign-in..."
        [ -n "$CLOCK_SIGNIN" ] && $CLOCK_SIGNIN
    fi
    if $CLOCK_CHECK &>/dev/null && { [ -z "$CLOCK_LOGIN" ] || $CLOCK_LOGIN &>/dev/null; }; then
        STATUS_CLOCK=OK
        echo "[OK] $CLOCK_LABEL ready."
    else
        echo ""
        echo "[INFO] $CLOCK_LABEL does not answer yet after its installation."
    fi
fi

# --- Final report ---
echo ""
echo "============================================"
echo " Final report"
echo "============================================"
print_status() {
    if [ "$2" = "OK" ]; then
        echo "  [OK] $1"
    else
        echo "  [MISSING] $1 - installation or sign-in incomplete"
    fi
}
print_status "$FORGE_LABEL" "$STATUS_FORGE"
print_status "$HOST_LABEL" "$STATUS_HOST"
print_status "$CLOCK_LABEL" "$STATUS_CLOCK"
echo "============================================"
echo ""

if [ "$STATUS_FORGE" = "OK" ] && [ "$STATUS_HOST" = "OK" ] && [ "$STATUS_CLOCK" = "OK" ]; then
    echo "Everything is installed and connected!"
    echo "Go back to Claude to continue."
else
    echo "Some tools are not ready yet."
    echo "Go back to Claude - it will tell you what is left to do"
    echo "and offer to rerun this script to finish."
fi
echo ""
read -p "Press Enter to close..."
'

# The facade of the forge, read by the script when it runs (its path may hold spaces: it goes in
# double quotes there).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${SCRIPT//__FORGE_JS__/$SCRIPT_DIR/forge/forge.mjs}"
SCRIPT="${SCRIPT//__CLOCK_JS__/$SCRIPT_DIR/clock/clock.mjs}"
SCRIPT="${SCRIPT//__HOST_JS__/$SCRIPT_DIR/host/host.mjs}"

# The Xs end the template: macOS's mktemp replaces only trailing Xs, and a suffix after them gave
# one fixed name, refused once it existed (every run after the first; seen in the 3.5.0 beta).
TMP=$(mktemp /tmp/hypervibe-setup-clis.XXXXXX) || { echo "[ERROR] No temporary file could be made in /tmp."; exit 1; }
echo "$SCRIPT" > "$TMP"
chmod +x "$TMP"
# --dry-run: the script is written and printed, nothing is launched (the recette reads it).
if [ "$1" = "--dry-run" ]; then
    cat "$TMP"
    exit 0
fi
# AppleScript can't handle the bash `'\''` quote-escape idiom (it isn't in single
# quotes here - we're already inside double quotes for `osascript -e`). Pass the
# tempfile path unquoted; mktemp guarantees it's free of spaces/special chars.
osascript -e "tell application \"Terminal\" to do script \"bash $TMP\"" -e "tell application \"Terminal\" to activate"
