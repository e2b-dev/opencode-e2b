---
"@e2b/opencode": patch
---

Fix a security issue in OpenCode 2 shell mode that allowed Git commands to run programs or write files on the host. Git commands now use the sandbox whenever it is enabled. Stage and commit changes in your local terminal because changes to `.git` do not sync back.
