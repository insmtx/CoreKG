package postgresdrv

import (
	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func init() {
	f := func(dsn string) (gorm.Dialector, error) { return postgres.Open(dsn), nil }
	dbtools.Register("postgres", f)
	dbtools.Register("postgresql", f)
}
