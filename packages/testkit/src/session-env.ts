// Run inside an agent session, tests would inherit its token and folders and behave as that session.
// Opt-in knobs (TOMRADE_TEST_*, TOMRADE_LIVE_*, TOMRADE_EVAL_*) and the person's CLAUDE_CONFIG_DIR stay.
for (const name of Object.keys(process.env)) {
  if (/^(TOMRADE_(MCP_TOKEN|AGENTS_DIR|NPM_PREFIX|NODE_SHIMS)|CLAUDECODE|CLAUDE_CODE_.*)$/.test(name)) delete process.env[name];
}
