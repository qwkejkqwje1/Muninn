import tseslint from "typescript-eslint"
import hooks from "eslint-plugin-react-hooks"

export default [{
  ignores: ["dist/**", "worker-dist/**", "public/**"]
},
// Серверный код: базовые правила TypeScript.
...tseslint.configs.recommended.map(config => ({
  ...config,
  files: ["worker/**/*.{ts,mjs}", "signal-worker/**/*.{js,mjs}"]
})),
{
  files: ["src/**/*.{ts,tsx}"],
  languageOptions: { parser: tseslint.parser },
  plugins: { "react-hooks": hooks },
  rules: {
    "react-hooks/rules-of-hooks": "error",
    "react-hooks/exhaustive-deps": "warn"
  }
}]
