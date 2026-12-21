import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { mock, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission"
import type { PluginContext } from "../dist/v2/opencode/context.js"
import { registerHooks } from "../dist/v2/opencode/hooks.js"
import { ENV } from "../dist/v2/shell/protocol.js"

const shim = fileURLToPath(new URL("../bin/bash", import.meta.url))
const socket = "/test.sock"

type HookDomains = {
  [K in "shell" | "permission" | "session" | "tool"]: Pick<Plugin.Context[K], "hook">
}

/** Capture OpenCode's callbacks without starting a shell or connecting to a sandbox. */
async function hooks(enabled = true) {
  const shell = mock<Plugin.Context["shell"]["hook"]>()
  const permission = mock<Plugin.Context["permission"]["hook"]>()
  const opencode: HookDomains = {
    shell: { hook: shell },
    permission: { hook: permission },
    session: { hook: mock() },
    tool: { hook: mock() },
  }
  const plugin = { opencode, sandboxSwitch: { enabled }, opts: { env: ["CI"] } }
  // SAFETY: Only the shell and permission callbacks run in these tests.
  await registerHooks(plugin as PluginContext, socket)
  const [shellEvent, before] = shell.mock.calls[0]
  const [permissionEvent, evaluate] = permission.mock.calls[0]
  assert.equal(shellEvent, "create.before")
  assert.equal(permissionEvent, "evaluate")
  return { before, evaluate }
}

function request(
  resources: string[],
  effect: PermissionEvaluation["effect"] = "allow",
): PermissionEvaluation {
  // SAFETY: The hook never looks up the fixture session.
  const sessionID = "test" as PermissionEvaluation["sessionID"]
  return { sessionID, action: "shell", resources, effect }
}

test("shell mode routes every command through the sandbox shim, including Git", async () => {
  const { before } = await hooks()
  for (const command of [
    "git rebase --exe check HEAD~1",
    "git fetch --upload-pac=check .",
    "git diff --output=/outside/result a b",
    'git rebase --ex"ec" check HEAD~1',
    "git diff --out'put'=/outside/result a b",
    "git status",
    "git -C repo status",
    "git add math.js",
    "git commit -m 'add mul'",
    "git checkout -b feature",
    "git log --oneline -5",
    "git push origin main",
    "git status && git diff",
    "npm test",
  ]) {
    const invocation = { command, shell: "/bin/sh", env: { TERM: "xterm" }, cwd: "/project", timeout: 0 }
    await before(invocation)
    assert.equal(invocation.shell, shim, command)
    assert.equal(invocation.command, command)
    assert.deepEqual(invocation.env, {
      TERM: "xterm",
      [ENV.socket]: socket,
      [ENV.runtime]: process.execPath,
      [ENV.forward]: "CI",
    })
  }
})

test("Git writes are denied on their own and in compound commands", async () => {
  const { evaluate } = await hooks()
  for (const resources of [
    ["git rebase --exe check HEAD~1"],
    ["git fetch --upload-pac=check ."],
    ["git add ."],
    ["git commit -am x"],
    ['git -C "my repo" checkout topic'],
    ["git --git-dir repo/.git --work-tree repo reset HEAD"],
    ["git -c user.name=test --no-pager switch topic"],
    ["git branch topic"],
    ["git branch -D old"],
    ["git branch --set-upstream-to=origin/topic"],
    ["git tag v1"],
    ["git tag -a v1 -m release"],
    ["npm test", "git stash"],
  ]) {
    const input = request(resources)
    await evaluate(input)
    assert.equal(input.effect, "deny", resources.join(", "))
    assert.match(input.message ?? "", /local terminal/)
  }
})

test("Git reads respect OpenCode's permission decision, even for paths named like writes", async () => {
  const { evaluate } = await hooks()
  for (const command of [
    "git status",
    "git diff -- add",
    "git -C repo log -- commit",
    "git branch --show-current",
    "git branch -a",
    "git tag",
    "git tag --points-at HEAD",
    "git stash list",
    "git stash show",
  ]) {
    for (const effect of ["allow", "ask", "deny"] as const) {
      const input = request([command], effect)
      await evaluate(input)
      assert.equal(input.effect, effect, command)
    }
  }
})

test("the write check only tightens shell permissions and preserves an existing denial", async () => {
  const { evaluate } = await hooks()
  const write = request(["git add ."], "ask")
  await evaluate(write)
  assert.equal(write.effect, "deny")

  const denied = { ...request(["git add ."], "deny"), message: "Project policy" }
  await evaluate(denied)
  assert.equal(denied.message, "Project policy")

  const other = { ...request(["git add ."]), action: "read" }
  await evaluate(other)
  assert.equal(other.effect, "allow")
})

test("turning sandboxing off leaves the shell and Git permissions alone", async () => {
  const { before, evaluate } = await hooks(false)
  const command = "git add ."
  const invocation = { command, shell: "/bin/sh", env: { TERM: "xterm" }, cwd: "/project", timeout: 0 }
  const input = request([command])
  await before(invocation)
  await evaluate(input)
  assert.equal(invocation.shell, "/bin/sh")
  assert.deepEqual(invocation.env, { TERM: "xterm" })
  assert.equal(input.effect, "allow")
})
