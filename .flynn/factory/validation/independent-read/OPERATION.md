# Independent read of a change

A change is read by someone other than its author: another agent pane, and a different model from the one that wrote it. A security-relevant change (the guard, the manifest's launch arguments, anything that runs commands) gets two such readers.

1. Read at the exact commit id under review, never at a branch name.
2. Check the change against its issue's acceptance criteria and against `guard/README.md` for the guard.
3. Write FINAL or BLOCK, with file:line evidence for every finding.
4. Do not read stored logins or tokens to do the read.
