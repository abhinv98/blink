#!/bin/sh
# Builds bin/blinkd with its Info.plist embedded (macOS needs it for mic + speech permission prompts).
set -e
cd "$(dirname "$0")/.."
mkdir -p bin
cat native/ActionPolicy.swift native/StopKey.swift native/blinkd.swift | swiftc -O -swift-version 5 - -o bin/blinkd \
  -framework Cocoa -framework ApplicationServices -framework Speech -framework AVFoundation \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist
codesign --force --sign - --identifier dev.blink.blinkd bin/blinkd 2>/dev/null || true
echo "built bin/blinkd"
# The voice lab: hands-free capture and transcription only, for npm run voice-test. It never controls the Mac.
swiftc -O -swift-version 5 native/VoiceLab.swift -o bin/voicelab -framework AVFoundation -framework Speech \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist
codesign --force --sign - --identifier dev.blink.voicelab bin/voicelab 2>/dev/null || true
echo "built bin/voicelab"
swiftc -O -swift-version 5 native/Transcribe26.swift -o bin/transcribe26 -framework AVFoundation -framework Speech \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist
codesign --force --sign - --identifier dev.blink.voicelab bin/transcribe26 2>/dev/null || true
echo "built bin/transcribe26"
