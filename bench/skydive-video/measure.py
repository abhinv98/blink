"""Per command: speech start/end from word timings; screen events (>2% of the screen changing between consecutive
frames at 15 fps, facecam and Skydive's pill masked) from speech start to the next command. Reports the first and the
last big event relative to the END of speech (negative = Skydive acted while still being spoken to)."""
import json, subprocess, numpy as np
FPS, W, H = 15, 320, 180
words = json.load(open("words.json"))["transcription"]
WL = [(x["text"].strip().lower().strip(".,?!\"'"), x["offsets"]["from"]/1000, x["offsets"]["to"]/1000) for x in words if x["text"].strip()]
cmds = json.load(open("commands.json"))
mask = np.ones((H, W), bool); mask[:int(H*265/720), int(W*1070/1280):] = False; mask[:int(H*60/720), int(W*330/1280):int(W*760/1280)] = False
def frames(start, dur):
    raw = subprocess.run(["ffmpeg","-loglevel","error","-ss",f"{start:.3f}","-t",f"{dur:.3f}","-i","video.mp4","-vf",f"fps={FPS},scale={W}:{H},format=gray","-f","rawvideo","-"],capture_output=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1,H,W).astype(np.int16)
def span(c):
    first = c["command"].lower().split()[0].strip(".,?!\"'")
    toks = c["last_words"].lower().split()
    s = next((w[1] for w in WL if w[1] >= c["near"]-1 and w[0].startswith(first)), c["near"])
    for i in range(len(WL)-len(toks)+1):
        if WL[i][1] < s-0.2 or WL[i][1] > s+16: continue
        if all(WL[i+k][0].startswith(toks[k]) for k in range(len(toks))): return s, WL[i+len(toks)-1][2]
    return s, None
out = []
for i, c in enumerate(cmds):
    s, e = span(c)
    if e is None: out.append({**c, "error": "phrase not found"}); continue
    nxt = cmds[i+1]["near"] if i+1 < len(cmds) else e + 10
    stop = min(e + 8, max(nxt, e + 2))
    fr = frames(s - 0.5, stop - s + 0.5)
    ev = []
    for k in range(1, len(fr)):
        f = float(((np.abs(fr[k]-fr[k-1]) > 25) & mask).sum()) / mask.sum()
        if f > 0.02: ev.append((round(s - 0.5 + k/FPS - e, 2), round(f, 3)))
    out.append({**c, "speech_start": round(s,2), "speech_end": round(e,2), "spoke_s": round(e-s,2),
                "first_event": ev[0][0] if ev else None, "last_event": ev[-1][0] if ev else None,
                "events": ev[:40], "window_end": round(stop-e,1)})
json.dump(out, open("results2.json","w"), indent=1)
for d in out:
    if "error" in d: print(f"{d['id']:15} {d['error']}"); continue
    big = [x for x in d["events"] if x[1] > 0.15]
    print(f"{d['id']:15} spoke {d['spoke_s']:5.2f}s | first {d['first_event']!s:>6} | last {d['last_event']!s:>6} | big: {big[:6]}")
