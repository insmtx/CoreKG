package dbinit

import (
	"context"
	"fmt"

	"github.com/ygpkg/yg-go/logs"
	"gorm.io/gorm"
)

// InitDBData 初始化数据
func InitDBData(ctx context.Context, db *gorm.DB, scriptDir string, envs map[string]string) error {
	if db == nil {
		logs.ErrorContextf(ctx, "db is nil, script dir: %s", scriptDir)
		return fmt.Errorf("db is nil, script dir: %s", scriptDir)
	}
	if err := db.AutoMigrate(&InitExecRecourd{}); err != nil {
		logs.ErrorContextf(ctx, "auto migrate init exec record table error: %v", err)
		return err
	}

	{
		err := ExecuteScripts(ctx, db, scriptDir, envs)
		if err != nil {
			logs.ErrorContextf(ctx, "execute sql files error: %v", err)
			return err
		}
		logs.InfoContextf(ctx, "execute sql files success")
	}
	return nil
}

// CheckConnect 检查连接是否正常
func CheckConnect(db *gorm.DB) error {
	originDb, err := db.DB()
	if err != nil {
		return err
	}
	err = originDb.Ping()
	if err != nil {
		return err
	}
	return nil
}
