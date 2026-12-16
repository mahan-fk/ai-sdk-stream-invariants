#!/usr/bin/env bun
// Entry point only. runCheck owns the commander wiring (program, check
// subcommand, options, help, exit-code mapping) so the CLI surface stays
// testable without spawning a process; this file just bridges process.argv.

import { runCheck } from './commands/check';

process.exitCode = await runCheck(process.argv.slice(2));
