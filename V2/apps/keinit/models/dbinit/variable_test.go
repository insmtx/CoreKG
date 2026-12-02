package dbinit

import (
	"testing"
)

func TestBuildVarReplacer(t *testing.T) {
	envs := map[string]string{
		"LLM_MODEL":           "m",
		"LLM_MODEL_URL":       "http://x",
		"BASE_HOST":           "it's",
		"ADMIN_PASSWORD_HASH": "",
	}
	got := buildVarReplacer(envs).Replace(
		"A @yg_LLM_MODEL B @yg_LLM_MODEL_URL C @yg_BASE_HOST D @yg_ADMIN_PASSWORD_HASH E {{input1}}")
	want := "A 'm' B 'http://x' C 'it''s' D '" + defaultAdminPasswordHash + "' E {{input1}}"
	if got != want {
		t.Fatalf("want %q\ngot  %q", want, got)
	}
}

func TestBuildVarReplacerMissingAdminHash(t *testing.T) {
	got := buildVarReplacer(map[string]string{"BASE_HOST": "x"}).Replace("@yg_ADMIN_PASSWORD_HASH")
	want := "'" + defaultAdminPasswordHash + "'"
	if got != want {
		t.Fatalf("want %q\ngot  %q", want, got)
	}
}

func TestQuoteSQL(t *testing.T) {
	if got := quoteSQL("a'b"); got != "'a''b'" {
		t.Fatalf("got %q", got)
	}
	if got := quoteSQL(""); got != "''" {
		t.Fatalf("got %q", got)
	}
}
