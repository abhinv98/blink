#!/bin/sh
# Blink installer for macOS.
#
#   curl -fsSL https://use2blink.dev/install.sh | sh
#
# Checks your Mac, offers to install Node.js with Homebrew, downloads Blink
# from https://github.com/abhinv98/blink and runs its setup. Nothing else on
# your Mac is changed without asking. Set BLINK_DIR to choose the folder
# (default: ~/blink). Read this file before running it if you like; it is short.
set -eu

REPO=https://github.com/abhinv98/blink

say() { printf '%s\n' "$*"; }
fail() { printf '\nBlink installer: %s\n' "$*" >&2; exit 1; }

# The script arrives through a pipe, so questions are read from the keyboard.
TTY=
if (: < /dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
ask() {
  if [ -z "$TTY" ]; then REPLY=$2; return; fi
  printf '%s ' "$1" > "$TTY"
  read -r REPLY < "$TTY" || REPLY=
  [ -n "$REPLY" ] || REPLY=$2
}

node_ok() {
  command -v node > /dev/null 2>&1 || return 1
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 24 || (a === 24 && b >= 2) ? 0 : 1)' 2> /dev/null
}

find_brew() {
  command -v brew 2> /dev/null && return
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$b" ]; then say "$b"; return; fi
  done
}

main() {
  DIR=${BLINK_DIR:-$HOME/blink}
  say "Blink installer"
  say ""

  [ "$(uname -s)" = Darwin ] || fail "Blink runs on macOS only."
  version=$(sw_vers -productVersion)
  [ "${version%%.*}" -ge 14 ] || fail "Blink needs macOS 14 or later. This Mac has macOS $version."
  say "✓ macOS $version"

  if ! xcode-select -p > /dev/null 2>&1; then
    xcode-select --install > /dev/null 2>&1 || true
    fail "Blink needs Apple's Command Line Tools to build its helper. An installer window should be open now. When it finishes, run this command again."
  fi
  say "✓ Command Line Tools"

  if ! node_ok; then
    have=$(node -v 2> /dev/null || say "not installed")
    brew=$(find_brew || true)
    [ -n "$brew" ] || fail "Blink needs Node.js 24.2 or later (found: $have). Install it from https://nodejs.org, then run this command again."
    ask "Blink needs Node.js 24.2 or later (found: $have). Install it with Homebrew now? [Y/n]" y
    case $REPLY in [Nn]*) fail "Install Node.js 24.2 or later from https://nodejs.org, then run this command again." ;; esac
    if "$brew" list node > /dev/null 2>&1; then "$brew" upgrade node; else "$brew" install node; fi
    PATH="$("$brew" --prefix)/bin:$PATH"
    export PATH
    hash -r 2> /dev/null || true
    node_ok || fail "Node.js was installed, but your PATH still finds $(command -v node) ($(node -v)). Put Homebrew's node first in your PATH, then run this command again."
  fi
  say "✓ Node.js $(node -v)"

  if [ -d "$DIR/.git" ]; then
    case $(git -C "$DIR" remote get-url origin 2> /dev/null || true) in
      *abhinv98/blink*) say "✓ Using the Blink folder that's already in $DIR" ;;
      *) fail "$DIR already exists and isn't Blink. Choose another folder, for example: curl -fsSL https://use2blink.dev/install.sh | BLINK_DIR=~/blink-mac sh" ;;
    esac
  elif [ -e "$DIR" ]; then
    fail "$DIR already exists. Choose another folder, for example: curl -fsSL https://use2blink.dev/install.sh | BLINK_DIR=~/blink-mac sh"
  else
    say ""
    say "Downloading Blink to ${DIR}…"
    git clone --quiet "$REPO" "$DIR"
  fi

  cd "$DIR"
  say ""
  say "Installing dependencies…"
  npm install --no-fund --no-audit --loglevel=error

  if [ -z "$TTY" ]; then
    say ""
    say "Blink is downloaded. Finish setup in Terminal with:"
    say "  cd \"$DIR\" && npm run setup"
    exit 0
  fi
  say ""
  npm run --silent setup < "$TTY"

  say "Next time, start Blink with:"
  say "  cd \"$DIR\" && npm start"
  ask "Start Blink now? [Y/n]" y
  case $REPLY in [Nn]*) exit 0 ;; esac
  exec npm start < "$TTY"
}

main "$@"
