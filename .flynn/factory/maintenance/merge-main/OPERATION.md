# Bring main into a pull-request branch

1. `git fetch origin main`, then `git merge --no-ff origin/main`. Do not rebase a branch that is already pushed.
2. Resolve any conflict, then check the merge with `git show --remerge-diff HEAD`: no output means the merge added nothing of its own.
3. Run the test-before-push operation again at the new commit before pushing.
