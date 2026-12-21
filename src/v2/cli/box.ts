/** opencode-e2b box <action> [name] */

import { parseArgs } from "node:util"
import { attachBox } from "../box/attach.js"
import { defaultBoxName, describeBoxes, findBox, killBox, listWithState, stopBox } from "../box/manage.js"
import { pullBox, pullSummary } from "../box/pull.js"
import { openInBrowser } from "../box/local.js"
import { webLink } from "../box/server.js"
import { upBox } from "../box/up.js"
import type { E2BAccess } from "../sandbox/create.js"
import { errorText } from "../shell/runner.js"
import { gitRoot } from "../sync/files.js"
import { UsageError } from "./usage-error.js"

const ACTIONS = new Set(["up", "open", "attach", "pull", "list", "stop", "kill"])

export async function boxCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      template: { type: "string", default: "opencode" },
      hours: { type: "string", default: "1" },
      domain: { type: "string" },
      attach: { type: "boolean", default: false },
      model: { type: "string" },
    },
  })
  const [action, given, ...extra] = positionals
  if (action === undefined || !ACTIONS.has(action)) {
    throw new UsageError(action ? `unknown box action "${action}"` : "say what to do with the box")
  }
  if (extra.length > 0) {
    throw new UsageError(`unexpected arguments: ${extra.join(" ")}`)
  }
  const access: E2BAccess = {
    apiKey: process.env.E2B_API_KEY,
    domain: values.domain ?? process.env.E2B_DOMAIN,
  }

  if (action === "list") {
    console.log(describeBoxes(await listWithState(access)))
    return 0
  }

  const root = await gitRoot(process.cwd())
  if (action === "up") {
    if (!root) {
      throw new Error("a box starts from a git repository, and this folder is not in one")
    }
    const hours = Number(values.hours)
    if (!(hours > 0)) {
      throw new UsageError("--hours must be a positive number")
    }
    const record = await upBox({
      root,
      name: await defaultBoxName(root, given),
      template: values.template,
      lifetimeMs: hours * 3_600_000,
      model: values.model,
      access,
      progress: (step) => {
        console.error(`[e2b] ${step}`)
      },
    })
    console.error(`[e2b] box "${record.name}" is up`)
    if (values.attach) {
      return attachBox(record, recordAccess(record, access))
    }
    // The box is up and saved by now. A link that fails must not fail the command.
    try {
      const link = await webLink(record, recordAccess(record, access))
      console.log(`Open it in the browser or the OpenCode app (one-time link, 5 minutes):\n  ${link}`)
      console.log(`Or open the TUI on it: opencode-e2b box attach ${record.name}`)
    } catch (err) {
      console.error(errorText(err))
      console.log(`Open the TUI on it: opencode-e2b box attach ${record.name}`)
    }
    return 0
  }

  const record = await findBox(root, given)
  const boxAccess = recordAccess(record, access)
  if (action === "attach") {
    return attachBox(record, boxAccess)
  }
  if (action === "open") {
    const link = await webLink(record, boxAccess)
    console.log(`One-time sign-in link for box "${record.name}" (5 minutes):\n  ${link}`)
    if (process.stdout.isTTY) {
      openInBrowser(link)
    }
    return 0
  }
  if (action === "pull") {
    console.log(pullSummary(record.name, await pullBox(record, boxAccess)))
    return 0
  }
  if (action === "stop") {
    await stopBox(record, boxAccess)
    console.log(`Box "${record.name}" is paused. Open or attach wakes it.`)
    return 0
  }
  await killBox(record, boxAccess)
  console.log(`Box "${record.name}" is deleted.`)
  return 0
}

/** A box lives in the region it was started in. */
function recordAccess(record: { domain?: string }, access: E2BAccess): E2BAccess {
  return { ...access, domain: record.domain ?? access.domain }
}
