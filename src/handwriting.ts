// Node side of the handwriting engine (handwriting-core.ts) with the font loaded from disk.
import { readFileSync } from "node:fs";
import { parseFont, handwrite as hw, writeLines as wl } from "./handwriting-core.ts";

const font = parseFont(readFileSync(new URL("./rowmans.jhf", import.meta.url), "utf8"));
export const handwrite = (text: string, box: { x: number; y: number; w: number; h: number }, seed = 7) => hw(font, text, box, seed);
export const writeLines = (text: string, at: { x: number; y: number; w: number; size: number }, seed = 7) => wl(font, text, at, seed);
