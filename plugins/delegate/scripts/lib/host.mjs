// The coding agent this plugin runs in, which is the one that hands tasks out: Claude Code,
// where the mod in hooks/ starts the bridge, or Codex, where codex/server.mjs does and says
// so in DELEGATE_HOST. A host is offered the agents of other vendors, and the texts it reads
// name its own way of doing things.
const HOSTS = {
  "claude-code": {
    name: "Claude Code",
    backends: ["codex", "agy"],
    delegate: (backend) => `subagent delegate:${backend}`,
    pickModel: (id) => `put --model ${id} on the first line of the prompt`,
    pickModelAndEffort: "Put --model <id>, and --effort <level> if wanted, on the first line of the prompt.",
    stop: "Stop it by stopping its subagent.",
    gone: "its subagent was gone",
    notReady: null,
    resume: (session) => `continue this conversation from a new delegate with --resume ${session}`,
    asked: "note: the user was asked about these and did not allow them, or the delegate was stopped before an answer came.",
    notAsked: (mode) =>
      `note: this conversation is in ${mode ?? "a"} permission mode, in which nobody is asked, so these were declined. They can be done once the user switches the conversation to a mode that allows them and the delegate is asked again.`
  },
  codex: {
    name: "Codex",
    backends: ["claude", "agy"],
    delegate: (backend) => `agent "${backend}"`,
    pickModel: (id) => `pass "${id}" as \`model\``,
    pickModelAndEffort: "Pass an id as `model`, and a level as `effort` if wanted.",
    stop: "Stop it with the `stop` tool.",
    gone: "the Codex session that started it was gone",
    notReady: "Codex hands its plugins only the environment variables their MCP config names. A key under another name does not reach the agent: docs/codex.md in the plugin's repository says how to pass it on.",
    resume: (session) => `continue this conversation with the \`send\` tool and this turn's id, or with \`start\` and \`resume\`: ${session}`,
    asked:
      "note: these were put to the user and not allowed, or could not be: a session that cannot show a question (`codex exec`, approval policy \"never\") declines it at once.",
    notAsked: (mode) =>
      `note: this session runs with ${mode ?? "permissions"}, in which nobody is asked, so these were declined. They can be done once the user gives the session, or this delegate, more.`
  }
};

export const HOST = HOSTS[process.env.DELEGATE_HOST] ?? HOSTS["claude-code"];
