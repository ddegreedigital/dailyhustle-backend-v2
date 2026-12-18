// eslint.config.cjs
const js = require("@eslint/js");
const globals = require("globals");
const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "coverage/**",
      "**/src/logger/**",
      "**/src/tests/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: "latest",
      globals: {
        ...globals.node,
        commonjs: true,
        es2021: true,
      },
    },
    rules: {
      "no-useless-escape": "off",
      "no-console": "warn",
      "no-empty-function": "error",
      "no-eq-null": "error",
      "prefer-const": "warn",
      "yoda": ["error", "never", { exceptRange: true }],
      "no-unneeded-ternary": "warn",
      "no-undefined": "error",
      "no-undef-init": "error",
      "no-constant-binary-expression": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-explicit-any": "error",
    },
    linterOptions: {
      reportUnusedDisableDirectives: false,
    },
  },
);
