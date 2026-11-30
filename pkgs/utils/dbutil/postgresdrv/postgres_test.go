package postgresdrv

import (
	"strings"
	"testing"

	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
)

func TestPostgresSchemeRegistered(t *testing.T) {
	_, err := dbtools.Open("postgres://u:p@127.0.0.1:1/db?sslmode=disable&connect_timeout=1")
	if err == nil {
		t.Fatal("expected connection error to unreachable host")
	}
	if strings.Contains(err.Error(), "unsupported db scheme") {
		t.Fatalf("postgres scheme not registered: %v", err)
	}
}
