import { copyFileSync } from "node:fs"

copyFileSync("dist/index.html", "../native/overlay.html")
copyFileSync("dist/desktop/desktop.html", "../native/desktop.html")
