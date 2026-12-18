import boundaries from "eslint-plugin-boundaries";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "V2/**",
      "docs/**",
      "frontend/web/**",
      "tests/ai-testing/artifacts/**",
      "tests/ai-testing/.cache/**",
      "tests/ai-testing/test-results/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    plugins: { boundaries },
    settings: {
      "import/resolver": {
        typescript: true,
        node: true,
      },
      "boundaries/elements": [
        { type: "shared", pattern: "packages/shared" },
        { type: "framework", pattern: "packages/framework" },
        { type: "contracts", pattern: "packages/contracts" },
        { type: "integrations", pattern: "packages/integrations" },
        { type: "module-domain", pattern: "packages/modules/*/src/domain", capture: ["module"] },
        {
          type: "module-application",
          pattern: "packages/modules/*/src/application",
          capture: ["module"],
        },
        {
          type: "module-infrastructure",
          pattern: "packages/modules/*/src/infrastructure",
          capture: ["module"],
        },
        {
          type: "module-interfaces",
          pattern: "packages/modules/*/src/interfaces",
          capture: ["module"],
        },
        { type: "module-root", pattern: "packages/modules/*/src", capture: ["module"] },
        { type: "backend-cli", pattern: "backend/cli/*/src" },
        { type: "backend", pattern: "backend/*/src" },
        { type: "frontend", pattern: "frontend/*/src" },
      ],
      "boundaries/files": [
        { pattern: "packages/modules/*/src/index.ts", category: "module-entry" },
      ],
    },
    rules: {
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          policies: [
            { from: { element: { type: "shared" } }, allow: { to: { element: { type: "shared" } } } },
            {
              from: { element: { type: "framework" } },
              allow: { to: { element: { types: ["shared", "framework", "contracts"] } } },
            },
            {
              from: { element: { type: "contracts" } },
              allow: { to: { element: { types: ["shared", "contracts"] } } },
            },
            {
              from: { element: { type: "module-domain" } },
              allow: { to: { element: { types: ["module-domain", "shared", "framework"] } } },
            },
            {
              from: { element: { type: "module-application" } },
              allow: {
                to: {
                  element: {
                    types: ["module-domain", "module-application", "shared", "framework", "contracts"],
                  },
                },
              },
            },
            {
              from: { element: { type: "module-infrastructure" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "module-domain",
                      "module-application",
                      "shared",
                      "framework",
                      "integrations",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "module-interfaces" } },
              allow: {
                to: {
                  element: {
                    types: ["module-domain", "module-application", "shared", "framework", "contracts"],
                  },
                },
              },
            },
            {
              from: { element: { type: "module-root" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "module-root",
                      "module-domain",
                      "module-application",
                      "module-infrastructure",
                      "module-interfaces",
                      "shared",
                      "framework",
                      "contracts",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "integrations" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "integrations",
                      "framework",
                      "shared",
                      "module-domain",
                      "module-application",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "backend" } },
              allow: {
                to: {
                  element: {
                    types: [
                      "backend",
                      "shared",
                      "framework",
                      "contracts",
                      "integrations",
                      "module-domain",
                      "module-application",
                      "module-infrastructure",
                      "module-interfaces",
                    ],
                  },
                },
              },
            },
            {
              from: { element: { type: "backend-cli" } },
              allow: { to: { element: { types: ["backend-cli", "contracts", "shared", "framework"] } } },
            },
            {
              from: { element: { type: "frontend" } },
              allow: { to: { element: { types: ["frontend", "contracts", "shared"] } } },
            },
            // Modules may only cross their own boundary through the public
            // index.ts; importing another module's internals is disallowed.
            {
              from: {
                element: {
                  types: [
                    "module-root",
                    "module-domain",
                    "module-application",
                    "module-infrastructure",
                    "module-interfaces",
                    "backend",
                  ],
                },
              },
              allow: { to: { file: { categories: "module-entry" } } },
            },
            {
              from: {
                element: {
                  types: [
                    "module-root",
                    "module-domain",
                    "module-application",
                    "module-infrastructure",
                    "module-interfaces",
                  ],
                },
              },
              disallow: {
                to: {
                  element: {
                    types: [
                      "module-domain",
                      "module-application",
                      "module-infrastructure",
                      "module-interfaces",
                    ],
                    captured: { module: "!{{ from.element.captured.module }}" },
                  },
                },
              },
              message: "Module {{from.element.captured.module}} must not import internals of module {{to.element.captured.module}}",
            },
          ],
        },
      ],
    },
  },
);
