#!/usr/bin/env node
import { Command } from "commander";

const program = new Command("fctry")
  .description("Delegate and track work in the local fctry factory")
  .version("0.1.0");

await program.parseAsync(process.argv);
