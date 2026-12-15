# Timing Skydive from a video

OpenAI hasn't published per-action times for Skydive, so these were measured from Theo's 25-minute live demo
(https://youtu.be/UJMrCTgJi0I). The video itself isn't in this repo.

1. Download it as `video.mp4` (for example with yt-dlp) and transcribe it with word timestamps into `words.json`
   (whisper.cpp: `whisper-cli -m ggml-medium.en.bin -f audio.wav -ml 1 -oj`, renamed to `words.json`).
2. `python3 measure.py` (needs ffmpeg and numpy). For every command in `commands.json` it finds when Theo stops
   speaking, then compares frames at 15 fps (facecam and Skydive's pill masked) to find when the screen changes.
   Output goes to `results.json`.

Every time in `docs/benchmark.md` was then checked by eye on frame strips at half-second steps.
