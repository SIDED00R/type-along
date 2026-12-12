import * as assert from 'node:assert';
import {findChangedLines} from '../llm_changes';

suite('llm_changes', () => {
  test('changed lines only final newline differs returns no lines', () => {
    assert.deepStrictEqual(findChangedLines('a\nb', 'a\nb\n'), []);
  });
});
