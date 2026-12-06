import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
  },
  {
    ignores: [
      "dist",
      "node_modules",
      ".wrangler",
      "coverage",
      ".test-output",
      "build",
      "data",
      "examples",
      "extensions",
      "releases",
      "skills",
      "tests",
      ".github",
    ],
  },
  // Main source configuration
  {
    extends: [
      js.configs.recommended,
      ...tseslint.configs.strictTypeChecked,
      ...tseslint.configs.stylisticTypeChecked,
    ],
    files: ["src/**/*.ts"],
    ignores: ["**/__tests__/**", "**/*.test.ts", "**/*.spec.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Strict rules - type safety
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/explicit-function-return-type": [
        "error",
        {
          allowExpressions: true,
          allowTypedFunctionExpressions: true,
          allowHigherOrderFunctions: true,
          allowDirectConstAssertionInArrowFunctions: true,
          allowConciseArrowFunctionExpressionsStartingWithVoid: true,
        },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/strict-boolean-expressions": [
        "error",
        {
          allowNullableBoolean: true,
          allowNullableString: true,
          allowNullableNumber: false,
          allowNullableObject: true,
        },
      ],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        {
          checksVoidReturn: {
            attributes: false,
            properties: false,
          },
        },
      ],
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/no-unnecessary-condition": "off",
      "@typescript-eslint/prefer-nullish-coalescing": [
        "error",
        {
          ignorePrimitives: { string: true, number: true },
        },
      ],
      "@typescript-eslint/prefer-optional-chain": "error",
      // Unsafe any rules
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        {
          allowNumber: true,
          allowBoolean: true,
        },
      ],
      "@typescript-eslint/restrict-plus-operands": [
        "error",
        {
          allowNumberAndString: true,
          allowAny: true,
        },
      ],
      "@typescript-eslint/no-confusing-void-expression": [
        "error",
        {
          ignoreArrowShorthand: true,
          ignoreVoidOperator: true,
        },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        {
          prefer: "type-imports",
          fixStyle: "inline-type-imports",
          disallowTypeAnnotations: true,
        },
      ],
      "@typescript-eslint/consistent-type-exports": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        {
          "ts-expect-error": true,
          "ts-ignore": true,
          "ts-nocheck": true,
          "ts-check": false,
        },
      ],
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-misused-spread": "off",
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSEnumDeclaration",
          message:
            "Use string literal unions or `as const` objects instead of TypeScript enums.",
        },
        {
          selector:
            "CallExpression[callee.object.name='z'][callee.property.name='any']",
          message: "Avoid z.any(); use z.unknown() or an explicit schema.",
        },
        {
          selector:
            "CallExpression[callee.object.object.name='z'][callee.object.property.name='coerce'][callee.property.name='number']",
          message:
            "Avoid z.coerce.number(); use strict decimal/finite integer parsing instead.",
        },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "child_process",
              importNames: ["exec", "execSync"],
              message:
                "Use execFile/execFileSync with shell: false and windowsHide: true.",
            },
            {
              name: "node:child_process",
              importNames: ["exec", "execSync"],
              message:
                "Use execFile/execFileSync with shell: false and windowsHide: true.",
            },
          ],
        },
      ],
      "no-empty": "error",
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-proto": "error",
      "no-script-url": "error",
      "no-extend-native": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-object-has-own": "error",
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: false, skipComments: false },
      ],
      "max-depth": ["error", 4],
      "max-lines-per-function": [
        "error",
        { max: 80, skipBlankLines: true, skipComments: true },
      ],
      "no-await-in-loop": "error",
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "@typescript-eslint/no-unsafe-enum-assignment": "off",
      "@typescript-eslint/no-unsafe-enum-comparison": "off",
      "@typescript-eslint/no-deprecated": "off",
      // Prevent console.log() which writes to stdout and corrupts MCP stdio transport
      // Only stderr output (error, warn) is safe for MCP servers
      "no-console": ["error", { allow: ["error", "warn"] }],
    },
  },
  // Test file configuration - catches unused imports/vars but relaxes
  // type-safety rules that conflict with test patterns (mocks, any casts)
  {
    files: ["src/**/__tests__/**/*.ts", "src/**/*.test.ts", "src/**/*.spec.ts"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // Core quality rules that should apply to tests
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_" },
      ],
      // Relax type-safety rules for test patterns (mocks, any casts, assertions)
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
    },
  },
  // Scripts configuration (strict unused/any rules while permitting CLI console output)
  {
    files: [
      "scripts/**/*.ts",
      "scripts/**/*.mjs",
      "test-server/scripts/**/*.ts",
      "test-server/scripts/**/*.mjs",
    ],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "off",
      "no-empty": "error",
      "prefer-object-has-own": "error",
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: false, skipComments: false },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "child_process",
              importNames: ["exec", "execSync"],
              message:
                "Use execFile/execFileSync with shell: false and windowsHide: true.",
            },
            {
              name: "node:child_process",
              importNames: ["exec", "execSync"],
              message:
                "Use execFile/execFileSync with shell: false and windowsHide: true.",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "TSEnumDeclaration",
          message:
            "Use string literal unions or `as const` objects instead of TypeScript enums.",
        },
        {
          selector:
            "CallExpression[callee.object.name='z'][callee.property.name='any']",
          message: "Avoid z.any(); use z.unknown() or an explicit schema.",
        },
        {
          selector:
            "CallExpression[callee.object.object.name='z'][callee.object.property.name='coerce'][callee.property.name='number']",
          message:
            "Avoid z.coerce.number(); use strict decimal/finite integer parsing instead.",
        },
      ],
    },
  },
  {
    files: ["test-server/scripts/test-manifest.ts"],
    rules: {
      "max-lines": "off",
    },
  },
);
