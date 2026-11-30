package dbutil

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate source file")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

func gormTag(line string) (string, bool) {
	const marker = `gorm:"`
	i := strings.Index(line, marker)
	if i < 0 {
		return "", false
	}
	rest := line[i+len(marker):]
	j := strings.IndexByte(rest, '"')
	if j < 0 {
		return "", false
	}
	return rest[:j], true
}

func TestNoMySQLOnlyGormTypes(t *testing.T) {
	bad := []*regexp.Regexp{
		regexp.MustCompile(`type:bigint unsigned(;|$)`),
		regexp.MustCompile(`type:int unsigned(;|$)`),
		regexp.MustCompile(`type:tinyint`),
		regexp.MustCompile(`type:int\(`),
		regexp.MustCompile(`type:(longtext|mediumtext|tinytext|blob)(;|$)`),
		regexp.MustCompile(`type:datetime`),
		regexp.MustCompile(`type:json(;|$)`),
		regexp.MustCompile(`unsigned`),
	}
	dirs := []string{
		filepath.Join(repoRoot(t), "apps"),
		filepath.Join(repoRoot(t), "pkgs"),
		filepath.Join(repoRoot(t), "vendor", "github.com", "ygpkg", "yg-go", "storage"),
	}
	for _, dir := range dirs {
		err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			for n, line := range strings.Split(string(data), "\n") {
				tag, ok := gormTag(line)
				if !ok {
					continue
				}
				for _, re := range bad {
					if re.MatchString(tag) {
						t.Errorf("%s:%d: mysql-only gorm type matches %q", path, n+1, re.String())
					}
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
