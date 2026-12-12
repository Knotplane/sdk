#!/usr/bin/env node
import { main } from "../dist/main.js";

try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : "Unknown failure";
  process.stderr.write(`knotplane: ${message}\n`);
  process.exitCode = 1;
}
