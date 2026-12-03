#!/usr/bin/env node
const [command] = process.argv.slice(2);

switch (command) {
  case "sql":
  case "migrate":
    console.error(`${command}: 尚未实现，等 backend/scripts/postgres 落地后接入`);
    process.exitCode = 1;
    break;
  default:
    console.log("keinit\n\n用法: keinit <command>\n\n命令:\n  sql       执行 SQL 迁移\n  migrate   执行数据迁移");
}
