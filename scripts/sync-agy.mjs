#!/usr/bin/env node
// Copies the bridge from the Claude Code plugin into the Antigravity one. agy installs a
// plugin by copying its folder and refuses links that lead out of it, so the plugin has to
// hold the files itself. tests/agy-plugin.test.mjs fails when the copy is out of date.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const from = fileURLToPath(new URL("../plugins/delegate/scripts", import.meta.url));
const to = fileURLToPath(new URL("../plugins/delegate-agy/scripts", import.meta.url));
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });
