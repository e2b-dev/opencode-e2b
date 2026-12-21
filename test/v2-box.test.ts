import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, test } from "bun:test"
import { PULL_REF, bundleScript, pullSummary } from "../dist/v2/box/pull.js"
import { boxName, listBoxes, readBox, removeBox, saveBox } from "../dist/v2/box/registry.js"
import { pipeTo } from "../dist/v2/box/local.js"
import { noLinkText, parsePairLink } from "../dist/v2/box/server.js"
import { usableModel } from "../dist/v2/box/up.js"
import { linkReply, upWithoutLink } from "../dist/v2/opencode/box-commands.js"

const temp = mkdtempSync(path.join(os.tmpdir(), "opencode-e2b-box-"))
afterAll(() => {
  rmSync(temp, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd })
    .toString()
    .trim()

function repo(name: string): string {
  const dir = path.join(temp, name)
  execFileSync("git", ["init", "-q", "-b", "main", dir])
  writeFileSync(path.join(dir, "a.txt"), "one\n")
  git(dir, "add", "a.txt")
  git(dir, "commit", "-qm", "base")
  return dir
}

const runScript = (dir: string, base: string | undefined, bundle: string) =>
  execFileSync("bash", ["-c", bundleScript(dir, "task", base, bundle)])
    .toString()
    .trim()

test("box names are safe as file names and branches", () => {
  assert.equal(boxName("Feature/Login Page"), "feature-login-page")
  assert.equal(boxName("..hidden.."), "hidden")
  assert.equal(boxName("fix_1.2"), "fix_1.2")
})

test("pull bundles commits and uncommitted work, and leaves the agent's index alone", () => {
  const box = repo("box")
  const base = git(box, "rev-parse", "HEAD")
  writeFileSync(path.join(box, "a.txt"), "two\n")
  git(box, "commit", "-qam", "agent commit")
  writeFileSync(path.join(box, "a.txt"), "three\n")
  writeFileSync(path.join(box, "new.txt"), "untracked\n")
  const statusBefore = git(box, "status", "--porcelain")

  const bundle = path.join(temp, "work.bundle")
  assert.equal(runScript(box, base, bundle), bundle)
  assert.equal(git(box, "status", "--porcelain"), statusBefore)

  const home = repo("home")
  git(home, "fetch", "-q", bundle, `+${PULL_REF}:refs/heads/e2b/task`)
  assert.deepEqual(git(home, "log", "--format=%s", `${base}..e2b/task`).split("\n"), [
    "Work in progress from box task",
    "agent commit",
  ])
  assert.equal(git(home, "show", "e2b/task:a.txt"), "three")
  assert.equal(git(home, "show", "e2b/task:new.txt"), "untracked")
})

test("pull reports nothing new when the box has no work", () => {
  const box = repo("idle")
  const base = git(box, "rev-parse", "HEAD")
  assert.equal(runScript(box, base, path.join(temp, "idle.bundle")), "OPENCODE_E2B_NOTHING_NEW")
})

test("the pull summary counts commits", () => {
  assert.equal(pullSummary("b", { log: "" }), 'Box "b" has no new work.')
  assert.equal(
    pullSummary("b", { branch: "e2b/b", log: "abc one" }),
    "Branch e2b/b has the box's work (1 commit):\nabc one",
  )
  assert.match(pullSummary("b", { branch: "e2b/b", log: "abc one\ndef two" }), /\(2 commits\)/)
})

test("the sign-in link is read from opencode pair output", () => {
  const out = [
    "",
    "  Open a link to connect. Links work once and expire in 5 minutes.",
    "",
    "  https://4096-abc.e2b.app/auth/connect/Q1DpTDp6iRXvPWAaeyzzRw",
    "",
    "  ██ ▄▄▄▄▄ █ ██▀▀▀█▄ ▄▄▀▀█",
  ].join("\n")
  assert.equal(parsePairLink(out), "https://4096-abc.e2b.app/auth/connect/Q1DpTDp6iRXvPWAaeyzzRw")
  assert.equal(parsePairLink("Error: no service running"), undefined)
})

test("a clipboard tool that exits before it reads does not end the process", async () => {
  // Bigger than a pipe buffer, so the write is still pending when the tool exits: EPIPE.
  const input = "x".repeat(1024 * 1024)
  assert.equal(await pipeTo("false", [], input), false)
  assert.equal(await pipeTo("true", [], input), true)
  assert.equal(await pipeTo("opencode-e2b-no-such-tool", [], input), false)
})

test("a copied sign-in link stays out of the reply", () => {
  const link = "https://4096-abc.e2b.app/auth/connect/Q1DpTDp6iRXvPWAaeyzzRw"
  const copied = linkReply('Box "b" is up.', "b", link, true)
  assert.equal(copied.includes(link), false)
  assert.equal(copied.split("\n")[0], 'Box "b" is up. Sign-in link copied.')
  const shown = linkReply('Box "b" is up.', "b", link, false)
  assert.equal(shown.split("\n")[0], `Box "b" is up. Sign-in link: ${link}`)
  assert.equal(shown.split(link).length, 2)
})

test("a box that gives no link still reports as up, and says what to do", () => {
  const reason = noLinkText("b", "Error: no service running")
  assert.match(reason, /^Box "b" did not give a sign-in link: Error: no service running\n/)
  assert.match(reason, /older version/)
  assert.match(noLinkText("b", ""), /^Box "b" did not give a sign-in link\.\n/)
  const reply = upWithoutLink("b", reason)
  assert.equal(reply.split("\n")[0], 'Box "b" is up, without a sign-in link.')
  assert.match(reply, /\/e2b-box open b tries again/)
})

test("the box uses the local model only when its provider has a key", () => {
  assert.equal(usableModel("anthropic/claude-haiku-5-5", ["anthropic"]), true)
  assert.equal(usableModel("openai/gpt-6", ["anthropic"]), false)
  assert.equal(usableModel(undefined, ["anthropic"]), false)
})

test("records are private to the user and round-trip", async () => {
  process.env.XDG_STATE_HOME = path.join(temp, "state")
  const record = {
    name: "task",
    sandboxId: "sbx",
    url: "https://4096-sbx.e2b.app",
    password: "secret",
    root: "/work/project",
    template: "opencode",
    createdAt: new Date().toISOString(),
  }
  await saveBox(record)
  assert.equal(statSync(path.join(temp, "state", "opencode-e2b", "boxes", "task.json")).mode & 0o777, 0o600)
  assert.deepEqual(await readBox("task"), record)
  assert.deepEqual(await listBoxes(), [record])
  await removeBox("task")
  assert.equal(await readBox("task"), undefined)
})
