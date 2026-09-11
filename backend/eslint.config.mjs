import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/**
 * 后端 ESLint 配置（flat config）。
 *
 * 定位：给存量代码加一道"能通过"的闸门，而不是一次性重排风格。
 * 因此规则集取「推荐 + 明确关掉的项目约定」，保证接入当天即绿，后续新代码受约束。
 * 与 CI 的 `npm run lint` 对应。
 */
export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'logs/**', 'uploads/**', 'prisma/migrations/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { sourceType: 'module', ecmaVersion: 2022 },
    },
    rules: {
      // 存量代码用 any 承接 DB 行 / JSON 字段（specConfig、addressSnapshot 等），逐步收敛。
      // 报告阶段三-17：off→warn——不再新增无审计的 any（CI 里 warn 不阻断，但本地可见），
      // 想看全量清单：npx eslint . | grep no-explicit-any | wc -l
      '@typescript-eslint/no-explicit-any': 'warn',
      // NestJS 里按需 require（admin.helpers / jwt）是刻意的懒加载，保留
      '@typescript-eslint/no-require-imports': 'off',
      // 未用变量：允许下划线前缀显式忽略；catch 绑定不强制使用
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      // 允许 `catch {}`（支付/队列里"吞掉异常继续走"是刻意行为）
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 日志统一走 pino（getLogger），但迁移期允许 console
      'no-console': 'off',
      // 关掉与 TS 语义重复/易误报的规则
      'no-prototype-builtins': 'off',
      'no-useless-escape': 'off',
      'prefer-const': 'off',
    },
  },
);
