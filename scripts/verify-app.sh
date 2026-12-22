#!/bin/bash
# Verify the self-contained Apple Silicon test bundle and its DMG.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="${1:-$ROOT/dist/Blink.app}"
DMG="${2:-$ROOT/dist/Blink-arm64-test.dmg}"
CONTENTS="$APP/Contents"
RESOURCES="$CONTENTS/Resources"
ORCHESTRATOR="$RESOURCES/orchestrator"
NODE="$RESOURCES/node/bin/node"

fail() {
  echo "VERIFY FAILED: $*" >&2
  exit 1
}

[[ "$(uname -s)" == "Darwin" ]] || fail "verification requires macOS"
for command_name in file lipo otool codesign plutil shasum hdiutil; do
  command -v "$command_name" >/dev/null 2>&1 || fail "missing tool: $command_name"
done
[[ -x /usr/libexec/PlistBuddy ]] || fail "missing /usr/libexec/PlistBuddy"
[[ -d "$APP" ]] || fail "app bundle not found: $APP"

required_files=(
  "Contents/Info.plist"
  "Contents/MacOS/Blink"
  "Contents/MacOS/whisper-server"
  "Contents/MacOS/voicelab"
  "Contents/Resources/assets/overlay.html"
  "Contents/Resources/assets/desktop.html"
  "Contents/Resources/native/canvas.html"
  "Contents/Resources/native/mermaid.min.js"
  "Contents/Resources/node/bin/node"
  "Contents/Resources/orchestrator/src/main.ts"
  "Contents/Resources/orchestrator/package.json"
  "Contents/Resources/orchestrator/package-lock.json"
  "Contents/Resources/orchestrator/node_modules/@anthropic-ai/claude-agent-sdk/package.json"
  "Contents/Resources/orchestrator/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/package.json"
  "Contents/Resources/ThirdPartyNotices.txt"
  "Contents/Resources/licenses/Node-LICENSE.txt"
  "Contents/Resources/licenses/Mermaid-LICENSE.txt"
  "Contents/Resources/licenses/whisper.cpp-LICENSE.txt"
  "Contents/Resources/licenses/React-LICENSE.txt"
  "Contents/Resources/licenses/ReactDOM-LICENSE.txt"
  "Contents/Resources/licenses/Motion-LICENSE.txt"
  "Contents/Resources/licenses/StackSans-OFL.txt"
)
for relative in "${required_files[@]}"; do
  [[ -s "$APP/$relative" ]] || fail "missing or empty resource: $relative"
done
[[ -x "$CONTENTS/MacOS/Blink" ]] || fail "Blink is not executable"
[[ -x "$CONTENTS/MacOS/whisper-server" ]] || fail "whisper-server is not executable"
[[ -x "$CONTENTS/MacOS/voicelab" ]] || fail "voicelab is not executable"
[[ -x "$NODE" ]] || fail "bundled Node is not executable"

plutil -lint "$CONTENTS/Info.plist" >/dev/null || fail "Info.plist syntax is invalid"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$CONTENTS/Info.plist")" == "Blink" ]] || \
  fail "CFBundleExecutable must be Blink"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$CONTENTS/Info.plist")" == "dev.blink.app" ]] || \
  fail "unexpected bundle identifier"
[[ "$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$CONTENTS/Info.plist")" == "14.0" ]] || \
  fail "macOS deployment target must be 14.0"

cmp -s "$ROOT/package.json" "$ORCHESTRATOR/package.json" || fail "staged package.json differs from checkout"
cmp -s "$ROOT/package-lock.json" "$ORCHESTRATOR/package-lock.json" || fail "staged package-lock.json differs from checkout"
cmp -s "$ROOT/native/canvas.html" "$RESOURCES/native/canvas.html" || fail "staged canvas.html differs from checkout"
[[ "$("$NODE" --version)" == "v26.15.1" ]] || fail "bundled Node is not v26.15.1"
[[ "$("$NODE" -p 'process.arch')" == "arm64" ]] || fail "bundled Node does not report arm64"

SDK_PACKAGES="$ORCHESTRATOR/node_modules/@anthropic-ai"
for unwanted in \
  claude-agent-sdk-darwin-x64 \
  claude-agent-sdk-linux-arm64 \
  claude-agent-sdk-linux-arm64-musl \
  claude-agent-sdk-linux-x64 \
  claude-agent-sdk-linux-x64-musl \
  claude-agent-sdk-win32-arm64 \
  claude-agent-sdk-win32-x64; do
  [[ ! -e "$SDK_PACKAGES/$unwanted" ]] || fail "irrelevant platform package staged: $unwanted"
done

check_linkage() {
  local binary="$1" linkage dependency
  linkage="$(otool -L "$binary")" || fail "otool could not inspect $binary"
  while IFS= read -r dependency; do
    [[ -n "$dependency" ]] || continue
    case "$dependency" in
      /opt/homebrew/*|/usr/local/*|/Users/*|/home/*|/tmp/*|/private/tmp/*|/Volumes/*|"$ROOT"/*)
        fail "external/build-path linkage in $binary: $dependency"
        ;;
      /System/Library/*|/usr/lib/*|@rpath/*|@loader_path/*|@executable_path/*)
        ;;
      *)
        fail "unexpected linkage in $binary: $dependency"
        ;;
    esac
  done < <(printf '%s\n' "$linkage" | tail -n +2 | awk '{print $1}')
}

macho_count=0
sdk_macho_count=0
while IFS= read -r -d '' binary; do
  if [[ "$(file -b "$binary")" == *"Mach-O"* ]]; then
    macho_count=$((macho_count + 1))
    case "$binary" in
      "$SDK_PACKAGES/claude-agent-sdk-darwin-arm64"/*)
        sdk_macho_count=$((sdk_macho_count + 1))
        ;;
    esac
    architectures="$(lipo -archs "$binary" 2>/dev/null | tr -d '[:space:]')" || \
      fail "lipo could not inspect $binary"
    [[ "$architectures" == "arm64" ]] || \
      fail "expected arm64-only binary, got '$architectures': $binary"
    check_linkage "$binary"
    # Strict verification works for ad-hoc signatures; no notarization/Gatekeeper claim is made.
    codesign --verify --strict --verbose=2 "$binary" || fail "invalid nested signature: $binary"
  fi
done < <(find "$CONTENTS" -type f -print0)
(( macho_count >= 5 )) || fail "expected Blink, whisper-server, voicelab, Node, and the SDK executable"
(( sdk_macho_count >= 1 )) || fail "Claude Agent SDK darwin-arm64 executable is missing"
codesign --verify --strict --verbose=2 "$APP" || fail "app bundle strict signature verification failed"

secret_paths="$(find "$APP" -type f \( \
  -name '.env' -o -name '.env.*' -o -name '.npmrc' -o -name 'id_rsa' -o \
  -name '*.pem' -o -name '*.key' -o -name '*.p12' -o -name '*.pfx' \
\) -print)"
[[ -z "$secret_paths" ]] || fail "secret/key files staged: $secret_paths"
# Scan our sources and resources, not third-party dependency code that legitimately contains
# certificate parsers and private-key marker strings.
secret_content="$(grep -R -I -l -E \
  'sk-ant-[[:alnum:]_-]{20,}|gh[pousr]_[[:alnum:]]{30,}|-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----' \
  "$ORCHESTRATOR/src" "$RESOURCES/assets" "$RESOURCES/native" "$CONTENTS/Info.plist" 2>/dev/null || true)"
[[ -z "$secret_content" ]] || fail "possible embedded secret in: $secret_content"

# Inspect resource-loading URLs, not ordinary external hyperlinks. The sole allowed dynamic
# URL is canvas.html's development-only fallback; packaged mode never requests it because
# the vendored Mermaid bundle is mandatory and checked above.
BLINK_VERIFY_RESOURCES="$RESOURCES" "$NODE" --input-type=module <<'NODE'
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.env.BLINK_VERIFY_RESOURCES;
const files = ["assets/overlay.html", "assets/desktop.html", "native/canvas.html"];
const allowedFallback = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js";
const failures = [];
for (const relative of files) {
  const html = readFileSync(join(root, relative), "utf8");
  const patterns = [
    /<(?:script|iframe|img|source|video|audio|link)\b[^>]*?\b(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\//gi,
    /(?:@import\s+|url\(\s*)["']?(?:https?:)?\/\//gi,
  ];
  for (const pattern of patterns) {
    if (pattern.test(html)) failures.push(`${relative}: external resource/font reference`);
  }
  const dynamicScript = /loadScript\(\s*["'](https?:\/\/[^"']+)["']/g;
  for (const match of html.matchAll(dynamicScript)) {
    if (relative !== "native/canvas.html" || match[1] !== allowedFallback) {
      failures.push(`${relative}: unexpected external script ${match[1]}`);
    }
  }
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
NODE

[[ -s "$DMG" ]] || fail "DMG not found or empty: $DMG"
[[ -s "$DMG.sha256" ]] || fail "DMG SHA256 file not found: $DMG.sha256"
(
  cd "$(dirname "$DMG")"
  shasum -a 256 -c "$(basename "$DMG.sha256")"
) || fail "DMG SHA256 mismatch"
hdiutil verify "$DMG" >/dev/null || fail "DMG structure/checksum verification failed"

echo "Verified $APP"
echo "Verified $DMG ($macho_count arm64 Mach-O files checked)"
