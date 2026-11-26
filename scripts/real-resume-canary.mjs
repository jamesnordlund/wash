// Preserve a fail-closed diagnostic for documented invocations of the old canary.
// It drove the legacy publisher through stdin and did not establish independent
// effective-context readback or protected approval for the actual candidate.
process.stderr.write(
  "Claude native resume canary disabled: Wash supports preview only. Use npm run smoke:skill for installed synthetic checks.\n",
);
process.exitCode = 1;
