import {builtinModules} from 'node:module';

import simpleImportSort from 'eslint-plugin-simple-import-sort';
import typescriptEslint from 'typescript-eslint';

export default [
  {
    files: ['**/*.ts'],
  },
  {
    plugins: {
      '@typescript-eslint': typescriptEslint.plugin,
      'simple-import-sort': simpleImportSort,
    },

    languageOptions: {
      parser: typescriptEslint.parser,
      ecmaVersion: 2022,
      sourceType: 'module',
      // naming-convention 의 types 조건이 타입 정보를 쓴다.
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },

    rules: {
      '@typescript-eslint/naming-convention': [
        'warn',
        {selector: 'default', format: ['camelCase']},
        {selector: 'import', format: ['camelCase', 'PascalCase']},
        {selector: 'typeLike', format: ['PascalCase']},
        // 상수는 CONSTANT_CASE 다. 모듈 최상위 const 중 바뀌는 객체와 함수는 lowerCamelCase 로 쓴다.
        {selector: 'enumMember', format: ['UPPER_CASE']},
        {
          selector: 'classProperty',
          modifiers: ['static', 'readonly'],
          format: ['UPPER_CASE', 'camelCase'],
        },
        {
          selector: 'variable',
          modifiers: ['const', 'global'],
          format: ['UPPER_CASE', 'camelCase'],
        },
        {
          selector: 'variable',
          modifiers: ['const', 'global'],
          types: ['boolean', 'number', 'string'],
          format: ['UPPER_CASE'],
        },
        {
          selector: 'variable',
          modifiers: ['const', 'global'],
          types: ['function'],
          format: ['camelCase'],
        },
        // 버리는 값 `_`.
        {
          selector: 'parameter',
          filter: {regex: '^_$', match: true},
          format: null,
        },
        // 식별자로 쓸 수 없는 키(파일 확장자, 파일 경로, glob)는 이름이 아니라 값이다.
        {
          selector: 'objectLiteralProperty',
          modifiers: ['requiresQuotes'],
          format: null,
        },
        // git 이 정한 이름: 환경 변수(GIT_INDEX_FILE 등)와 변경 상태 글자(A, M, D).
        {
          selector: 'objectLiteralProperty',
          filter: {regex: '^(GIT_[A-Z_]+|[AMD])$', match: true},
          format: null,
        },
      ],
      'simple-import-sort/imports': [
        'warn',
        {
          groups: [
            [`^(node:|(${builtinModules.join('|')})(/|$))`],
            ['^@?\\w'],
            ['^\\.'],
          ],
        },
      ],

      curly: 'warn',
      eqeqeq: 'warn',
      'no-throw-literal': 'warn',
      semi: 'warn',
    },
  },
];
