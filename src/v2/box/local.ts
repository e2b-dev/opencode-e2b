/**
 * Hand a box's sign-in link to this machine: the browser, or the clipboard for the
 * OpenCode app. Both run where OpenCode's server runs, which is the user's machine.
 * Best effort: callers print the link too.
 */

import { spawn } from "node:child_process"

export function openInBrowser(link: string): void {
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open"
  const child = spawn(opener, [link], { detached: true, stdio: "ignore" })
  child.on("error", () => undefined)
  child.unref()
}

/** Resolves true when the text is on the clipboard. */
export async function copyToClipboard(text: string): Promise<boolean> {
  for (const [command, ...args] of clipboardCommands()) {
    if (await pipeTo(command, args, text)) {
      return true
    }
  }
  return false
}

function clipboardCommands(): string[][] {
  if (process.platform === "darwin") {
    return [["pbcopy"]]
  }
  if (process.platform === "win32") {
    return [["clip"]]
  }
  return [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]]
}

/** Resolves true when the command took the input and exited with 0. Never rejects or throws. */
export function pipeTo(command: string, args: string[], input: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["pipe", "ignore", "ignore"] })
    child.on("error", () => {
      resolve(false)
    })
    // A tool that exits before it reads (xclip with no display) makes the write fail with EPIPE.
    // Without a listener that error is uncaught and ends the process. The exit code tells the result.
    child.stdin.on("error", () => undefined)
    child.on("exit", (code) => {
      resolve(code === 0)
    })
    child.stdin.end(input)
  })
}
