import * as assert from 'node:assert';
import {changedLines} from '../llmChanges';

suite('llmChanges', () => {
  test('changed lines only final newline differs returns no lines', () => {
    assert.deepStrictEqual(changedLines('a\nb', 'a\nb\n'), []);
  });
});
