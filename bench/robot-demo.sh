#!/bin/sh
# The Skydive robot-game test, recorded with macOS screencapture.
# Blink gets typed commands (same pipeline as voice) one after another; each waits for the previous to finish.
# Output: an mp4 of the whole screen plus logs/robot-demo.jsonl with per-request timings.
set -e
cd "$(dirname "$0")/.."
OUT=${OUT:-/tmp/blink-robot-demo}; rm -rf "$OUT"; mkdir -p "$OUT"
LOG=logs/robot-demo.jsonl; rm -f "$LOG"

# record in 30 s segments until told to stop (stopping a screencapture recording early loses it)
# (each segment is compressed as soon as it's done: raw recordings are about 3 MB a second)
( i=0; while [ ! -f "$OUT/stop" ]; do i=$((i+1)); f="$OUT/seg-$(printf %03d $i)"
    screencapture -V 30 -k -C -x "$f.mov"
    ( ffmpeg -loglevel error -y -i "$f.mov" -vf "scale=1280:-2,fps=24" -c:v h264_videotoolbox -b:v 2500k -an "$f.mp4" && rm -f "$f.mov" ) &
  done; wait ) &
REC=$!
START=$(date +%s)

mkfifo "$OUT/cmd"
BLINK_LOG=$LOG node src/main.ts --text < "$OUT/cmd" > "$OUT/blink.out" 2>&1 &
BLINK=$!
exec 3>"$OUT/cmd"
until grep -q "Blink ready" "$OUT/blink.out" 2>/dev/null; do sleep 0.5; done
sleep 2

say_to_blink() { # send a command and wait until its audit line is written
  n=$(cat "$LOG" 2>/dev/null | wc -l)
  echo ">>> $1" >> "$OUT/commands.txt"; echo "$1" >&3
  until [ "$(cat "$LOG" 2>/dev/null | wc -l)" -gt "$n" ]; do sleep 1; done
  sleep 4
}

while IFS= read -r line; do [ -n "$line" ] && say_to_blink "$line"; done < "${1:-bench/robot-demo.txt}"

sleep 3; touch "$OUT/stop"; exec 3>&-; kill $BLINK 2>/dev/null || true; wait $REC 2>/dev/null || true
END=$(date +%s)
ls "$OUT"/seg-*.mp4 | sed "s/^/file '/; s/$/'/" > "$OUT/list.txt"
ffmpeg -loglevel error -y -f concat -safe 0 -i "$OUT/list.txt" -c copy "$OUT/blink-robot-test.mp4"
echo "recorded $((END-START)) s -> $OUT/blink-robot-test.mp4"
