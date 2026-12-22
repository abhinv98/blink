#!/bin/bash
# Build an unsigned-for-distribution, ad-hoc-signed Apple Silicon test app and DMG.
# Public redistribution rights for Anthropic's bundled Claude executable must be reviewed
# before any public release. This packaging is intentionally only a test artifact.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "build-app.sh requires an Apple Silicon Mac (Darwin arm64)" >&2
  exit 1
fi

for command_name in curl shasum tar npm xcrun swiftc cmake codesign hdiutil plutil file; do
  command -v "$command_name" >/dev/null 2>&1 || {
    echo "Missing required build tool: $command_name" >&2
    exit 1
  }
done
[[ -x /usr/libexec/PlistBuddy ]] || { echo "Missing /usr/libexec/PlistBuddy" >&2; exit 1; }

# Node 26.15.1 (LTS "Lithium") satisfies Blink's >=24.2 engine (import.meta.main).
# https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.gz
# https://nodejs.org/dist/v26.15.1/SHASUMS256.txt
NODE_VERSION="26.15.1"
NODE_SHA256="61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515"

# Official whisper.cpp release v1.9.6, tag target 96ec4d9823e9d0211944172da35f9f29134af990.
# https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6
WHISPER_VERSION="1.9.6"
WHISPER_SHA256="7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445"

# Official npm artifact; the checksum pins the exact vendored browser bundle and license.
# https://registry.npmjs.org/mermaid/-/mermaid-13.0.0.tgz
MERMAID_VERSION="13.0.0"
MERMAID_SHA256="b53f1c4cf2da9c6c17fc1f09c47e5468a53df95b946bf971de53fcd675e0400f"

DIST="$ROOT/dist"
WORK="$DIST/.app-build"
DOWNLOADS="$WORK/downloads"
APP="$DIST/Blink.app"
CONTENTS="$APP/Contents"
RESOURCES="$CONTENTS/Resources"
ORCHESTRATOR="$RESOURCES/orchestrator"
DMG_ROOT="$DIST/dmg-root"
DMG="$DIST/Blink-arm64-test.dmg"

rm -rf "$WORK" "$APP" "$DMG_ROOT"
rm -f "$DMG" "$DMG.sha256"
mkdir -p "$DOWNLOADS" "$CONTENTS/MacOS" "$RESOURCES/assets" \
  "$RESOURCES/native" "$RESOURCES/node/bin" "$RESOURCES/orchestrator" "$RESOURCES/licenses"

# Make static-library archives deterministic where the Apple toolchain supports it.
export ZERO_AR_DATE=1

download() {
  local url="$1" output="$2" expected="$3" actual
  curl --fail --location --retry 3 --proto '=https' --tlsv1.2 \
    "$url" --output "$output"
  actual="$(shasum -a 256 "$output" | awk '{print $1}')"
  if [[ "$actual" != "$expected" ]]; then
    echo "SHA256 mismatch for $url" >&2
    echo "expected: $expected" >&2
    echo "actual:   $actual" >&2
    exit 1
  fi
}

echo "==> Installing locked root and UI dependencies"
npm ci --no-audit --no-fund
# build:ui performs npm ci in ui/ before running the locked Vite build.
npm run build:ui

for html in native/overlay.html native/desktop.html; do
  [[ -s "$html" ]] || { echo "UI build did not produce $html" >&2; exit 1; }
done

echo "==> Building Blink app shell"
cp native/Info.plist "$CONTENTS/Info.plist"
# The source plist retains the development helper identity; packaged permissions belong to Blink.app.
/usr/libexec/PlistBuddy -c 'Set :CFBundleExecutable Blink' "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier dev.blink.app' "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleName Blink' "$CONTENTS/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :LSUIElement false' "$CONTENTS/Info.plist"
plutil -lint "$CONTENTS/Info.plist"

# blinkd.swift has top-level startup code. An unchanged temporary main.swift copy lets
# swiftc compile it alongside the other files without modifying the native sources.
cp native/blinkd.swift "$WORK/main.swift"
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 -D BLINK_APP_SHELL \
  native/ActionPolicy.swift \
  native/StopKey.swift \
  native/NativeTransport.swift \
  native/AppShell.swift \
  native/DesktopServices.swift \
  native/DesktopWindow.swift \
  "$WORK/main.swift" \
  -o "$CONTENTS/MacOS/Blink" \
  -framework Cocoa \
  -framework ApplicationServices \
  -framework Speech \
  -framework AVFoundation \
  -framework WebKit \
  -framework Security \
  -framework CryptoKit
chmod 0755 "$CONTENTS/MacOS/Blink"

# Hands-free voice: finds each sentence from the microphone and transcribes it on the Mac. In the app it runs
# under Blink's own Microphone and Speech Recognition permission (src/listen.ts sets VOICELAB_CHILD).
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 \
  native/VoiceLab.swift \
  -o "$CONTENTS/MacOS/voicelab" \
  -framework AVFoundation \
  -framework Speech
chmod 0755 "$CONTENTS/MacOS/voicelab"

cp native/overlay.html native/desktop.html "$RESOURCES/assets/"
cp native/canvas.html "$RESOURCES/native/canvas.html"

echo "==> Staging official Node.js v$NODE_VERSION darwin-arm64"
NODE_ARCHIVE="$DOWNLOADS/node-v$NODE_VERSION-darwin-arm64.tar.gz"
download \
  "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-arm64.tar.gz" \
  "$NODE_ARCHIVE" "$NODE_SHA256"
tar -xzf "$NODE_ARCHIVE" -C "$WORK"
NODE_ROOT="$WORK/node-v$NODE_VERSION-darwin-arm64"
cp "$NODE_ROOT/bin/node" "$RESOURCES/node/bin/node"
cp "$NODE_ROOT/LICENSE" "$RESOURCES/licenses/Node-LICENSE.txt"
chmod 0755 "$RESOURCES/node/bin/node"
[[ "$("$RESOURCES/node/bin/node" --version)" == "v$NODE_VERSION" ]] || {
  echo "Bundled Node version check failed" >&2
  exit 1
}

echo "==> Installing production orchestrator dependencies for darwin-arm64"
cp package.json package-lock.json "$ORCHESTRATOR/"
cp -R src "$ORCHESTRATOR/src"
(
  cd "$ORCHESTRATOR"
  npm ci --omit=dev --os=darwin --cpu=arm64 --no-audit --no-fund
)

SDK_PACKAGES="$ORCHESTRATOR/node_modules/@anthropic-ai"
[[ -d "$SDK_PACKAGES/claude-agent-sdk-darwin-arm64" ]] || {
  echo "The Claude Agent SDK darwin-arm64 package was not installed" >&2
  exit 1
}
# npm normally excludes incompatible optional packages already. Remove any extras without
# flattening or otherwise rewriting the real node_modules dependency layout.
for unwanted in \
  claude-agent-sdk-darwin-x64 \
  claude-agent-sdk-linux-arm64 \
  claude-agent-sdk-linux-arm64-musl \
  claude-agent-sdk-linux-x64 \
  claude-agent-sdk-linux-x64-musl \
  claude-agent-sdk-win32-arm64 \
  claude-agent-sdk-win32-x64; do
  rm -rf "$SDK_PACKAGES/$unwanted"
done

echo "==> Staging pinned Mermaid v$MERMAID_VERSION"
MERMAID_ARCHIVE="$DOWNLOADS/mermaid-$MERMAID_VERSION.tgz"
download \
  "https://registry.npmjs.org/mermaid/-/mermaid-$MERMAID_VERSION.tgz" \
  "$MERMAID_ARCHIVE" "$MERMAID_SHA256"
tar -xzf "$MERMAID_ARCHIVE" -C "$WORK" package/dist/mermaid.min.js package/LICENSE
cp "$WORK/package/dist/mermaid.min.js" "$RESOURCES/native/mermaid.min.js"
cp "$WORK/package/LICENSE" "$RESOURCES/licenses/Mermaid-LICENSE.txt"

echo "==> Building whisper.cpp v$WHISPER_VERSION with static libraries and embedded Metal shaders"
WHISPER_ARCHIVE="$DOWNLOADS/whisper.cpp-v$WHISPER_VERSION.tar.gz"
download \
  "https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v$WHISPER_VERSION" \
  "$WHISPER_ARCHIVE" "$WHISPER_SHA256"
tar -xzf "$WHISPER_ARCHIVE" -C "$WORK"
WHISPER_SOURCE="$WORK/whisper.cpp-$WHISPER_VERSION"
cmake -S "$WHISPER_SOURCE" -B "$WORK/whisper-build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 \
  -DBUILD_SHARED_LIBS=OFF \
  -DGGML_METAL=ON \
  -DGGML_METAL_EMBED_LIBRARY=ON \
  -DGGML_NATIVE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_CCACHE=OFF \
  -DWHISPER_BUILD_IS_DEV=OFF \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_BUILD_SERVER=ON \
  -DWHISPER_CURL=OFF \
  -DWHISPER_SDL2=OFF
cmake --build "$WORK/whisper-build" --target whisper-server \
  --parallel "$(sysctl -n hw.ncpu)"
cp "$WORK/whisper-build/bin/whisper-server" "$CONTENTS/MacOS/whisper-server"
cp "$WHISPER_SOURCE/LICENSE" "$RESOURCES/licenses/whisper.cpp-LICENSE.txt"
chmod 0755 "$CONTENTS/MacOS/whisper-server"

cp LICENSE "$RESOURCES/licenses/Blink-LICENSE.txt"
cp ui/node_modules/react/LICENSE "$RESOURCES/licenses/React-LICENSE.txt"
cp ui/node_modules/react-dom/LICENSE "$RESOURCES/licenses/ReactDOM-LICENSE.txt"
cp ui/node_modules/motion/LICENSE.md "$RESOURCES/licenses/Motion-LICENSE.txt"
cp ui/src/assets/OFL.txt "$RESOURCES/licenses/StackSans-OFL.txt"
cp native/ThirdPartyNotices.txt "$RESOURCES/ThirdPartyNotices.txt"

echo "==> Ad-hoc signing nested Mach-O files inside-out"
# Do not replace this with codesign --deep: every nested executable/library is signed first.
while IFS= read -r -d '' binary; do
  if [[ "$(file -b "$binary")" == *"Mach-O"* ]]; then
    codesign --force --sign - --timestamp=none "$binary"
  fi
done < <(find "$CONTENTS" -depth -type f ! -path "$CONTENTS/MacOS/Blink" -print0)
codesign --force --sign - --identifier dev.blink.app --timestamp=none "$APP"
codesign --verify --strict --verbose=2 "$APP"

echo "==> Creating test DMG"
mkdir -p "$DMG_ROOT"
ditto "$APP" "$DMG_ROOT/Blink.app"
ln -s /Applications "$DMG_ROOT/Applications"
[[ "$(readlink "$DMG_ROOT/Applications")" == "/Applications" ]] || {
  echo "DMG Applications symlink is incorrect" >&2
  exit 1
}
hdiutil create -volname Blink -fs HFS+ -format UDZO -imagekey zlib-level=9 \
  -ov -srcfolder "$DMG_ROOT" "$DMG"
(
  cd "$DIST"
  shasum -a 256 Blink-arm64-test.dmg > Blink-arm64-test.dmg.sha256
)

echo "Built $DMG"
echo "SHA256: $(shasum -a 256 "$DMG" | awk '{print $1}')"
