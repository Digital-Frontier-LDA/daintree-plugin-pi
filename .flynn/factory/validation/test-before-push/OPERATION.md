# Test a commit before it is pushed

Run the checks CI would run, at the exact commit you are about to push, and record the result.

1. Commit first. Note the full commit id: `git rev-parse HEAD`.
2. Run the suites on the build machine your team uses for tests, not on a shared laptop:
   - `npm test` (all suites: `test/worker-guard.test.mjs` and the Pi state-detection fixture replay `test/pi-state-replay.test.mjs`; needs Node 22.18+ or 23.6+)
   - `npm run test:guard` (the guard policy and the Pi extension handler; needs Node 22.18+ or 23.6+)
   - `bash guard/parity.sh <path-to-no-interpreter-hook.sh>` (the guard must agree with the reference hook on every shared case)
   - `npm run validate` when the manifest (`plugin.json`) changed
3. Report the commit id, the pass and fail counts, and where the log is kept.
4. A check that could not run is reported as NOT RUN, never as passed.
