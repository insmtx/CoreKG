#!/usr/bin/env node
const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("insgraph 0.0.0");
} else {
  console.log("insgraph CLI\n\n用法: insgraph <command>\n\n命令:\n  --version  显示版本");
}
