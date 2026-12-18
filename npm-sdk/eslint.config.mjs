import ruleset from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";

const rules = {
  ...ruleset.configs.recommended.rules,
  "@typescript-eslint/no-explicit-any": "warn",
  "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
};

export default [{
  files: ["src/**/*.ts"],
  plugins: { "@typescript-eslint": ruleset },
  languageOptions: { parser, parserOptions: { project: "./tsconfig.json" } },
  rules,
}];
