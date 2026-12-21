const TAKES_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"])
const WRITES =
  /^(add|rm|mv|restore|commit|checkout|switch|reset|merge|rebase|cherry-pick|revert|fetch|pull|push|apply|am)$/
const BRANCH_WRITE =
  /^(-[dDmMcCfut]|--(delete|move|copy|force|track|no-track|set-upstream|unset-upstream|edit-description))/
const TAG_WRITE = /^(-[adsufmF]|--(annotate|delete|sign|local-user|force|message|file))/

/**
 * Catch common writes to the sandbox's one-way copy of .git. This helps prevent
 * lost work. Shell routing is independent of this best-effort check.
 */
export function isGitWrite(resource: string): boolean {
  const words = resource.match(/'[^']*'|"[^"]*"|\S+/g)
  if (words?.[0] !== "git") {
    return false
  }
  // Skip global options, then inspect only the subcommand. In `git diff -- add`, add is a path.
  let i = 1
  while (words[i]?.startsWith("-")) {
    i += TAKES_VALUE.has(words[i]) ? 2 : 1
  }
  const command = words[i]
  const arg = words[i + 1]
  if (command === "stash") {
    return arg !== "list" && arg !== "show"
  }
  if (command === "branch" || command === "tag") {
    const write = command === "branch" ? BRANCH_WRITE : TAG_WRITE
    return !!arg && (!arg.startsWith("-") || write.test(arg))
  }
  return WRITES.test(command)
}
