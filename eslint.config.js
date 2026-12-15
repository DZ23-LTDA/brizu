import js from "@eslint/js";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      ".tmp/**",
      "dist",
      ".output",
      ".vinxi",
      "src/routeTree.gen.ts",
      "src/integrations/supabase/types.ts",
      "scripts-fase111.ts",
      // Projetos nativos gerados pelo Capacitor — não são código nosso e faziam
      // o lint varrer milhares de arquivos, deixando o comando inutilizável.
      "android/**",
      "ios/**",
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "server-only",
              message:
                "TanStack Start does not use the Next.js `server-only` package. Rename the module to `*.server.ts` or mark it with `@tanstack/react-start/server-only`.",
            },
          ],
        },
      ],
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    // M10-A: o ambiente do servidor entra por src/lib/config (validado na partida).
    files: ["src/**/*.{ts,tsx}"],
    ignores: [
      "src/lib/config/**",
      // idêntico byte a byte no outro repositório
      "src/lib/mobile/store-links.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":not(MemberExpression[property.name='NODE_ENV'], MemberExpression[property.value='NODE_ENV']) > MemberExpression:matches([object.name='process'], [object.property.name='process']):matches([property.name='env'], [property.value='env'])",
          message:
            "Leia o ambiente por lerAmbiente (@/lib/config/ambiente.server); só NODE_ENV é direto.",
        },
      ],
    },
  },
  eslintPluginPrettier,
);
