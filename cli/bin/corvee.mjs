#!/usr/bin/env node
import { run, CliError } from "../lib/cli.mjs";

run(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof CliError ? `corvee: ${e.message}` : `corvee: unexpected error: ${e.stack || e}`);
  process.exit(1);
});
