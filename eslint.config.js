import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // extensions/*/shopify.d.ts is written by Shopify CLI.
  { ignores: ["build", ".react-router", ".shopify", "extensions/*/dist", "extensions/*/shopify.d.ts"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  { languageOptions: { globals: globals.node } },
  // TypeScript checks undefined names itself, and knows the globals Shopify adds.
  { files: ["**/*.{ts,tsx}"], rules: { "no-undef": "off" } },
);
