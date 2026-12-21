/**
 * The OpenCode hooks: where shell commands run, the sync after file edits, the warm
 * start, the git rules, and the note in the shell tool's description.
 */

import { fileURLToPath } from "node:url"
import type { PluginContext } from "./context.js"
import { isGitWrite } from "../shell/git.js"
import { ENV } from "../shell/protocol.js"

// dist/v2/opencode/hooks.js -> bin/bash at the package root.
const SHIM = fileURLToPath(new URL("../../../bin/bash", import.meta.url))
/** OpenCode tools that change files on the host. Their changes go to the sandbox right away. */
const EDIT_TOOLS = new Set(["edit", "write", "patch"])
const SANDBOX_NOTE = [
  "Commands run in an isolated E2B Linux sandbox (bash), not on the user machine.",
  "The project is at the same path there. It is synced before and after every command: your file edits are visible to commands, and files that commands change come back.",
  "Gitignored files (node_modules, dist, build output, coverage, logs) exist only in the sandbox. Read them with e2b_read or this tool, not with the read tool.",
  "Git runs in the sandbox too. Changes to .git never sync back. Leave staging, commits and other Git writes to the user in their local terminal.",
  "Servers must listen on 0.0.0.0. Use e2b_preview_url to give the user a link.",
].join(" ")

export async function registerHooks(plugin: PluginContext, socket: string): Promise<void> {
  const { opencode, opts, runner, sandboxSwitch } = plugin

  // Shell quoting and Git option abbreviations make it unsafe to pick host commands by text.
  // Only set the shell and env here, since OpenCode can still deny the command.
  await opencode.shell.hook("create.before", (invocation) => {
    if (!sandboxSwitch.enabled) {
      return
    }
    invocation.env = {
      ...invocation.env,
      [ENV.socket]: socket,
      [ENV.runtime]: process.execPath,
      [ENV.forward]: opts.env.join(","),
    }
    invocation.shell = SHIM
  })

  // Start the sandbox while the model thinks, so the first command does not wait for it.
  await opencode.session.hook("prompt", () => {
    if (sandboxSwitch.enabled) {
      runner.warm()
    }
  })

  await opencode.tool.hook("execute.after", (input) => {
    if (sandboxSwitch.enabled && input.status === "completed" && EDIT_TOOLS.has(input.tool)) {
      runner.syncSoon()
    }
  })

  await opencode.permission.hook("evaluate", (input) => {
    if (!sandboxSwitch.enabled || input.action !== "shell" || input.effect === "deny") {
      return
    }
    if (input.resources.some(isGitWrite)) {
      input.effect = "deny"
      input.message =
        "Git history and index changes do not sync back from the sandbox. Leave Git writes to the user in their local terminal."
    }
  })

  const describe = (input: { tools: Record<string, { description: string }> }) => {
    const shell = input.tools.shell
    if (sandboxSwitch.enabled && shell && !shell.description.includes(SANDBOX_NOTE)) {
      shell.description = `${shell.description}\n\n${SANDBOX_NOTE}`
    }
  }
  await opencode.session.hook("context", describe)
  await opencode.session.hook("compaction", describe)
  await opencode.session.hook("generate", describe)
}
