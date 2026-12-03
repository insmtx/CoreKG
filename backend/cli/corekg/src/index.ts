#!/usr/bin/env node
const args = process.argv.slice(2);

if (args.includes("--version")) {
  console.log("corekg 0.0.0");
} else {
  console.log("corekg CLI\n\n用法: corekg <command>\n\n命令:\n  --version  显示版本");
}
