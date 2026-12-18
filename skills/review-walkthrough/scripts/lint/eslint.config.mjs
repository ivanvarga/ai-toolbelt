import js from "@eslint/js";
import sonarjs from "eslint-plugin-sonarjs";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig({
  files: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
  extends: [js.configs.recommended, tseslint.configs.recommended],
  plugins: { sonarjs },
  languageOptions: { globals: { ...globals.browser, ...globals.node } },
  rules: {
    "no-else-return": "warn",
    "no-lonely-if": "warn",
    "no-nested-ternary": "warn",
    "no-negated-condition": "warn",
    "no-unneeded-ternary": "warn",
    "max-depth": ["warn", 2],
    complexity: ["warn", 10],
    "max-params": "warn",
    "prefer-const": "warn",
    "no-param-reassign": "warn",
    "sonarjs/cognitive-complexity": ["warn", 10],
  },
});
