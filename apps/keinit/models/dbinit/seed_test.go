package dbinit

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestSeedSQLIsPostgres(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "scripts", "postgres")
	files := []string{"v1.0_1__insert_chat.sql", "v1.0_2__insert_account.sql", "v1.0_3__insert_setting.sql"}
	bad := []string{"`", "SET NAMES", "INTO @", "SUBSTRING_INDEX("}
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		s := string(data)
		code := stripSQLStrings(s)
		if strings.Contains(code, "`") {
			t.Errorf("%s has backtick identifier", name)
		}
		for _, b := range bad[1:] {
			if strings.Contains(s, b) {
				t.Errorf("%s contains %q", name, b)
			}
		}
		if regexp.MustCompile(`(?m)(JOIN|INTO|FROM|UPDATE)\s+user\b`).MatchString(s) {
			t.Errorf("%s has unquoted user identifier", name)
		}
		for _, tok := range regexp.MustCompile(`@yg_[A-Z_]+`).FindAllString(s, -1) {
			switch tok {
			case "@yg_BASE_HOST", "@yg_LLM_MODEL_APIKEY", "@yg_AGENT_MODEL_APIKEY", "@yg_ADMIN_PASSWORD_HASH":
			default:
				t.Errorf("%s uses unknown token %s", name, tok)
			}
		}
	}
	all, err := os.ReadFile(filepath.Join(root, files[0]))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(all), "{{input1}}") {
		t.Error("prompt template {{input1}} was lost")
	}
	acct, err := os.ReadFile(filepath.Join(root, files[1]))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(acct), "split_part(@yg_BASE_HOST, '://', 2)") &&
		!strings.Contains(string(acct), "position('://' in @yg_BASE_HOST)") {
		t.Error("admin_login_setting domain must tolerate a scheme-less BASE_HOST")
	}
}

// stripSQLStrings returns the SQL with quoted literals removed, so identifiers can be checked
// without tripping on prompt text (markdown fences and the like).
func stripSQLStrings(s string) string {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] != '\'' {
			out = append(out, s[i])
			continue
		}
		for i++; i < len(s); i++ {
			if s[i] == '\\' {
				i++
				continue
			}
			if s[i] == '\'' {
				if i+1 < len(s) && s[i+1] == '\'' {
					i++
					continue
				}
				break
			}
		}
	}
	return string(out)
}
