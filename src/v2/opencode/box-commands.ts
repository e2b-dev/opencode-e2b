/**
 * Slash commands for boxes: /e2b-box and /e2b-secrets. They do what the CLI does,
 * except attach: that is /e2b-attach, from the TUI plugin (tui.ts), because it takes over
 * the terminal. /e2b-box open gives a sign-in link for the browser or the OpenCode app. Replies never show a box password or a key.
 */

import type { Plugin } from "@opencode/plugin"
import { defaultBoxName, describeBoxes, findBox, killBox, listWithState, stopBox } from "../box/manage.js"
import { pullBox, pullSummary } from "../box/pull.js"
import { copyToClipboard, openInBrowser } from "../box/local.js"
import { webLink } from "../box/server.js"
import { upBox } from "../box/up.js"
import { networkFor } from "../options.js"
import {
  PROVIDERS,
  PROVIDER_IDS,
  isProvider,
  removeProviderKey,
  secretName,
  setProviderKey,
  storedProviders,
} from "../providers.js"
import type { E2BAccess } from "../sandbox/create.js"
import { errorText } from "../shell/runner.js"
import type { PluginContext } from "./context.js"

type SessionID = Parameters<Plugin.Context["session"]["synthetic"]>[0]["sessionID"]

const BOX_USAGE =
  "Usage: /e2b-box up|open|pull|list|stop|kill [name]. The name defaults to the current branch, or the project's only box. To open a box in this TUI: /e2b-attach [name]."
const BOX_ACTIONS = new Set(["up", "open", "pull", "list", "stop", "kill"])
const SECRETS_USAGE = `Usage: /e2b-secrets set|remove <provider>, or /e2b-secrets list. Providers: ${PROVIDER_IDS.join(", ")}.`

/**
 * The reply that hands over a sign-in link. The TUI and the app show only the first line at
 * first, so it stays short. A copied link is left out: the reply stays in the session.
 */
export function linkReply(status: string, name: string, link: string, copied: boolean): string {
  return [
    copied ? `${status} Sign-in link copied.` : `${status} Sign-in link: ${link}`,
    `Paste it in the browser, or in the OpenCode app under Settings > Servers > Add server. It works once, for 5 minutes.`,
    `/e2b-box open ${name} opens the browser and copies a new one. /e2b-attach ${name} opens the box here in the TUI.`,
  ].join("\n")
}

/** The reply to `/e2b-box up` when the box started but gave no sign-in link. */
export function upWithoutLink(name: string, reason: string): string {
  return [
    `Box "${name}" is up, without a sign-in link.`,
    reason,
    `/e2b-box open ${name} tries again. /e2b-attach ${name} opens the box here in the TUI.`,
  ].join("\n")
}

export async function registerBoxCommands(plugin: PluginContext): Promise<void> {
  const { opencode, opts, root } = plugin
  const access: E2BAccess = { apiKey: process.env.E2B_API_KEY, domain: opts.domain }

  const reply = async (sessionID: SessionID, text: string, summary = text) => {
    await opencode.session.synthetic({
      sessionID,
      text: `[e2b] ${text}`,
      description: `e2b · ${summary}`,
      resume: false,
    })
  }

  /** The model new sessions use here, so the box's sessions use it too. */
  const defaultModel = async (): Promise<string | undefined> => {
    const model = await opencode.model.default().then(
      (response) => response.data,
      () => undefined,
    )
    return model ? `${model.providerID}/${model.id}` : undefined
  }

  const linkText = async (status: string, name: string, link: string): Promise<string> =>
    linkReply(status, name, link, await copyToClipboard(link))

  /** The text of the reply to `/e2b-box <action> [name]`. */
  const box = async (
    action: string | undefined,
    given: string | undefined,
    progress: (step: string) => void,
  ): Promise<string> => {
    if (action === undefined || !BOX_ACTIONS.has(action)) {
      return BOX_USAGE
    }
    if (action === "list") {
      return describeBoxes(await listWithState(access))
    }
    if (!root) {
      return "Boxes need a git repository, and this folder is not in one."
    }
    if (action === "up") {
      const name = await defaultBoxName(root, given)
      const record = await upBox({
        root,
        name,
        template: opts.template,
        lifetimeMs: opts.boxLifetimeMs,
        model: await defaultModel(),
        access,
        network: networkFor(opts),
        progress: (step) => {
          progress(`Box "${name}": ${step}...`)
        },
      })
      // The box is up and saved by now. A link that fails must not report the start as failed.
      try {
        return await linkText(`Box "${record.name}" is up.`, record.name, await webLink(record, access))
      } catch (err) {
        return upWithoutLink(record.name, errorText(err))
      }
    }
    const record = await findBox(root, given)
    const boxAccess = { ...access, domain: record.domain ?? access.domain }
    if (action === "open") {
      // A link works once, so the browser and the clipboard each get their own.
      openInBrowser(await webLink(record, boxAccess))
      return linkText(
        `Opened box "${record.name}" in the browser.`,
        record.name,
        await webLink(record, boxAccess),
      )
    }
    if (action === "pull") {
      return pullSummary(record.name, await pullBox(record, boxAccess))
    }
    if (action === "stop") {
      await stopBox(record, boxAccess)
      return `Box "${record.name}" is paused. /e2b-box open wakes it.`
    }
    await killBox(record, boxAccess)
    return `Box "${record.name}" is deleted.`
  }

  /** The text of the reply to `/e2b-secrets <action> [provider]`. */
  const secrets = async (action: string | undefined, provider: string | undefined): Promise<string> => {
    if (action === "list") {
      const stored = await storedProviders(access)
      return stored.length > 0 ? `Model keys stored for: ${stored.join(", ")}` : "No model keys stored yet."
    }
    if ((action !== "set" && action !== "remove") || provider === undefined || !isProvider(provider)) {
      return SECRETS_USAGE
    }
    if (action === "remove") {
      return (await removeProviderKey(provider, access))
        ? `Deleted the stored ${provider} key.`
        : `No ${provider} key was stored.`
    }
    // The key comes from OpenCode's own environment, never from the prompt: prompts are kept in the session.
    const value = process.env[PROVIDERS[provider].env]
    if (!value) {
      return `${PROVIDERS[provider].env} is not set where OpenCode runs. Set it, or run: opencode-e2b secrets set ${provider}`
    }
    await setProviderKey(provider, value, access)
    return `Stored ${PROVIDERS[provider].env} as E2B secret ${secretName(provider)}. Boxes get it through the egress proxy only.`
  }

  const words = (text: string | undefined) => (text ?? "").trim().split(/\s+/).filter(Boolean)

  await opencode.command.transform((commands) => {
    commands.add({
      name: "e2b-box",
      description: "Run OpenCode in an E2B box: /e2b-box up|open|pull|list|stop|kill [name]",
      execute: async ({ sessionID, prompt }) => {
        const [action, name] = words(prompt.text)
        // Starting a box takes about half a minute. Each step is a message, in order, before the result.
        let shown = Promise.resolve()
        const text = await box(action, name, (step) => {
          shown = shown.then(() => reply(sessionID, step))
        })
        await shown
        await reply(sessionID, text, text.split("\n")[0])
      },
    })

    commands.add({
      name: "e2b-secrets",
      description: "Store model keys for boxes as E2B secrets: /e2b-secrets set|list|remove [provider]",
      execute: async ({ sessionID, prompt }) => {
        const [action, provider] = words(prompt.text)
        await reply(sessionID, await secrets(action, provider))
      },
    })
  })
}
