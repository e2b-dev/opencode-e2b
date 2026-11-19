/** OpenCode 2 serving inside a box, behind a password. */

import { Sandbox } from "e2b"
import type { E2BAccess } from "../sandbox/create.js"
import { quote, sh } from "../sync/remote.js"
import type { BoxRecord } from "./registry.js"

export const PORT = 4096
const HEALTH_TIMEOUT_MS = 90_000

/**
 * Make sure the box has OpenCode 2. The public opencode template gets it as `opencode2`;
 * until then it is installed next to OpenCode 1, the same way the template does it.
 */
export async function ensureOpencode(sandbox: Sandbox): Promise<void> {
  const present = (await sh(sandbox, "command -v opencode2 || true")).trim()
  if (present === "") {
    await sh(
      sandbox,
      "sudo npm install -g --prefix /opt/opencode2 @opencode/cli >/dev/null && sudo ln -sf /opt/opencode2/bin/opencode2 /usr/local/bin/opencode2",
    )
  }
}

/**
 * Start OpenCode as the box's background service and wait until its API answers.
 * Resolves with the public URL. It must be the service, not `opencode serve`:
 * `opencode pair` only makes sign-in links for the service.
 */
export async function startServer(
  sandbox: Sandbox,
  root: string,
  password: string,
  env: Record<string, string>,
): Promise<string> {
  const settings = [
    "hostname 0.0.0.0",
    `port ${PORT}`,
    'password "$OPENCODE_E2B_PASSWORD"',
    ...Object.entries(env).map(([key, value]) => `env ${key} ${quote(value)}`),
  ]
  await sh(
    sandbox,
    [
      ...settings.map((setting) => `opencode2 service set ${setting} >/dev/null`),
      `cd ${quote(root)}`,
      "opencode2 service start >/dev/null",
    ].join(" && "),
    { OPENCODE_E2B_PASSWORD: password },
  )
  const url = `https://${sandbox.getHost(PORT)}`
  await waitHealthy(url, password)
  await openProject(url, password, root)
  return url
}

/** Wait until the API answers with the password. The web page alone answers before the API is ready. */
export async function waitHealthy(url: string, password: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  while (Date.now() < deadline) {
    const response = await fetch(`${url}/api/info`, { headers: authHeader(password) }).catch(() => undefined)
    if (response?.ok) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(
    `OpenCode in the box did not start within ${HEALTH_TIMEOUT_MS / 1000} s (check with: opencode2 service status)`,
  )
}

/**
 * A one-time link that signs a browser or the OpenCode app in to the box. It works once
 * and expires in 5 minutes. Wakes a paused box first.
 */
export async function webLink(record: BoxRecord, access: E2BAccess): Promise<string> {
  const sandbox = await Sandbox.connect(record.sandboxId, access)
  await waitHealthy(record.url, record.password)
  const link = parsePairLink(await sh(sandbox, `opencode2 pair --url ${quote(record.url)}`))
  if (!link) {
    throw new Error("OpenCode in the box did not print a sign-in link")
  }
  return link
}

/** The sign-in link in `opencode pair` output, which also holds a QR code. */
export function parsePairLink(out: string): string | undefined {
  return /https:\/\/\S+\/auth\/connect\/\S+/.exec(out)?.[0]
}

/** The web UI lists the folders the server has opened. Open the project once, so it is one click away. */
async function openProject(url: string, password: string, root: string): Promise<void> {
  const query = new URLSearchParams({ "location[directory]": root })
  const response = await fetch(`${url}/api/location?${query.toString()}`, { headers: authHeader(password) })
  if (!response.ok) {
    throw new Error(`OpenCode in the box could not open ${root}: HTTP ${response.status}`)
  }
}

function authHeader(password: string) {
  return { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` }
}
