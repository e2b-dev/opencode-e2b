# @e2b/opencode

## 0.2.2

### Patch Changes

- e1c39f2: Fix a security issue in OpenCode 2 shell mode that allowed Git commands to run programs or write files on the host. Git commands now use the sandbox whenever it is enabled. Stage and commit changes in your local terminal because changes to `.git` do not sync back.

## 0.2.1

### Patch Changes

- e82bf09: Publish to npm as `@e2b/opencode`, released from CI over trusted publishing.
