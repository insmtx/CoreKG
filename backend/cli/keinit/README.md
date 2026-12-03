# keinit CLI

初始化命令：建表、建 ES 索引、建对象存储 bucket、写系统设置与初始 API Key。

一次性执行，可重复运行但必须幂等。构建：`pnpm --filter @corekg/cli-keinit build`；`sql` / `migrate` 待迁移脚本落地后接入。
