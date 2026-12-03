import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "V2/**", "docs/**"],
  },
  ...tseslint.configs.recommended,
);
