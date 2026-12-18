#!/usr/bin/env node
// The `blink` command: `npm link` (or `npm install -g .`) in the Blink folder puts it on your PATH.
import { main } from "../src/cli.ts";
process.exitCode = await main(process.argv.slice(2));
