/**
 * The TUI part of the OpenCode 2 plugin: /e2b-attach [name] opens the box's TUI in this
 * terminal. It suspends this TUI the way /editor does, and resumes it when you quit the box's
 * TUI. Quitting only closes that view: the box and its agent keep working.
 */

import type { Plugin } from "@opencode/plugin/tui"

async function attach(context: Plugin.Context, given: string | undefined): Promise<void> {
  const [{ openTui, prepareAttach }, { findBox }, { parseOptions }, { gitRoot }] = await Promise.all([
    import("./box/attach.js"),
    import("./box/manage.js"),
    import("./options.js"),
    import("./sync/files.js"),
  ])
  const record = await findBox(await gitRoot(process.cwd()), given)
  const access = {
    apiKey: process.env.E2B_API_KEY,
    domain: record.domain ?? parseOptions(context.options).domain,
  }
  // Waking a paused box can take a while. Do it while this TUI still shows, not on a blank terminal.
  context.ui.toast.show({ message: `Opening box "${record.name}"...`, variant: "info" })
  const opencode = await prepareAttach(record, access)
  await context.renderer.suspend()
  try {
    await openTui(record, opencode)
  } finally {
    await context.renderer.resume()
  }
  context.ui.toast.show({
    message: `Back from box "${record.name}". It keeps working. /e2b-attach ${record.name} to go back.`,
    variant: "info",
  })
}

const tui: Plugin.Definition = {
  id: "e2b",
  setup: (context) => {
    context.keymap.layer(() => ({
      // The prompt has its own input mode; global keeps the command reachable from it, like OpenCode's own.
      mode: "global",
      commands: [
        {
          id: "e2b.attach",
          title: "Attach to an E2B box",
          description: "Open the box's TUI here. Quit it (Ctrl+C) to come back; the box keeps working.",
          palette: true,
          slash: { name: "e2b-attach", arguments: true },
          run: async (input) => {
            const name = input?.trim().split(/\s+/)[0] || undefined
            await attach(context, name).catch(async (err) => {
              const { errorText } = await import("./shell/runner.js")
              context.ui.toast.show({ message: errorText(err), variant: "error" })
            })
          },
        },
      ],
    }))
  },
}

export default tui
