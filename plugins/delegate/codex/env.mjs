// Set before anything of scripts/lib is loaded: server.mjs imports this first.
import os from "node:os";
import path from "node:path";

process.env.DELEGATE_HOST = "codex";
// Codex names a plugin's data folder to its hooks only, not to its MCP servers.
process.env.DELEGATE_STATE_DIR ||= path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "plugins", "data", "delegate", "turns");
