import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

// Same rules as .eslintrc.json (next lint was removed in Next 16).
export default [
  { ignores: [".next/**", "node_modules/**", "data/**", "data-e2e/**", ".test-data/**", "next-env.d.ts"] },
  ...compat.config({
    extends: ["next/core-web-vitals", "next/typescript"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
    },
  }),
];
