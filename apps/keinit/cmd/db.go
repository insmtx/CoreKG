package main

import (
	"context"
	"time"

	"github.com/insmtx/corekg/apps/keinit/models/dbinit"
	_ "github.com/insmtx/corekg/pkgs/utils/dbutil/postgresdrv"
	"github.com/spf13/cobra"
	"github.com/ygpkg/yg-go/config"
	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
	_ "github.com/ygpkg/yg-go/dbtools/v2/mysqldrv"
	"github.com/ygpkg/yg-go/logs"
)

func initDBCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:     "init-db",
		Aliases: []string{"init-mysql"},
		Run: func(cmd *cobra.Command, args []string) {
			ctx := logs.WithContextFields(context.Background(), "cmd", "init-db")
			logs.InfoContextf(ctx, "start init-db")
			if err := initDBEnv(ctx); err != nil {
				logs.ErrorContextf(ctx, "init-db failed, %s", err)
				return
			}
			logs.InfoContextf(ctx, "end init-db")
		},
	}
	cmd.Flags().StringVarP(&sqlDir, "sql-dir", "s", "./scripts/postgres", "sql dir path.")
	return cmd
}

func initDBEnv(ctx context.Context) error {
	cfg := config.Conf()
	if cfg.MainConf.DatabaseConns == nil {
		logs.ErrorContextf(ctx, "database config is empty")
		return nil
	}

	var err error
	for i := 0; ; i++ {
		err := dbtools.InitMultiDBConn(cfg.MainConf.DatabaseConns)
		if err != nil {
			logs.ErrorContextf(ctx, "connect db failed, %s retry %d times", err, i)
			time.Sleep(time.Second * 10)
			continue
		}

		if err := dbinit.CheckConnect(dbtools.Core()); err != nil {
			logs.ErrorContextf(ctx, "ping db failed: %s", err)
			time.Sleep(time.Second * 10)
			continue
		}

		logs.InfoContextf(ctx, "connect db success")
		break
	}
	if err != nil {
		logs.ErrorContextf(ctx, "connect db failed: %s", err)
		return err
	}

	if _, err := initDatabase(ctx, cfg); err != nil {
		logs.ErrorContextf(ctx, "init database tables failed: %s", err)
		return err
	}
	logs.InfoContextf(ctx, "init database tables success")

	err = dbinit.InitDBData(ctx, dbtools.Core(), sqlDir, envs)
	if err != nil {
		logs.ErrorContextf(ctx, "init db data failed: %s", err)
		return err
	}
	logs.InfoContextf(ctx, "init db data success")

	err = dbinit.UpsertCoreSettings(ctx, dbtools.Core(), settingFile)
	if err != nil {
		logs.ErrorContextf(ctx, "upsert core settings failed: %s", err)
		return err
	}
	logs.InfoContextf(ctx, "upsert core settings success")

	return nil
}
