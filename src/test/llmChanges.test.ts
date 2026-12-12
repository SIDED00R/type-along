import * as assert from 'node:assert';
import {changedLines} from '../llmChanges';

suite('llmChanges', () => {
  test('LLM 이 바꾼 줄은 넣거나 고친 정답 줄이고, 새 파일은 모든 줄이다', () => {
    assert.deepStrictEqual(changedLines('a\nb\n', 'a\nx\nb\n'), [1]);
    assert.deepStrictEqual(changedLines('a = 1\n', 'a = 2\n'), [0]);
    assert.deepStrictEqual(changedLines('', 'a\nb\n'), [0, 1]);
    const base = 'def a():\n    pass\n';
    assert.deepStrictEqual(
      changedLines(base, `${base}\n\ndef b():\n    pass\n`),
      [2, 3, 4, 5],
      '빈 줄 둘과 함께 붙인 함수'
    );
  });

  test('파일 끝 줄바꿈 하나만 다르면 바꾼 줄이 없다', () => {
    assert.deepStrictEqual(changedLines('a\nb', 'a\nb\n'), []);
    assert.deepStrictEqual(changedLines('a\nb\n', 'a\nb'), []);
  });
});
