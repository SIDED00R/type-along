import * as assert from 'node:assert';

import {findCoveredLines} from '../text_diff/text_position';

suite('text_position', () => {
  registerCoveredLineTests();
});

function registerCoveredLineTests(): void {
  test('covered lines empty range returns line holding it', () => {
    assert.deepStrictEqual(findCoveredLines('ab\ncd\nef\n', [[3, 3]]), [1]);
  });

  test('covered lines lone newline range returns line it ends', () => {
    assert.deepStrictEqual(findCoveredLines('ab\ncd\nef\n', [[2, 3]]), [0]);
  });

  test('covered lines range starting with mid line newline skips that line', () => {
    assert.deepStrictEqual(findCoveredLines('ab\ncd\nef\n', [[2, 5]]), [1]);
  });

  test('covered lines range ending with newline does not count next line', () => {
    assert.deepStrictEqual(findCoveredLines('ab\ncd\nef\n', [[3, 9]]), [1, 2]);
  });

  test('covered lines unordered ranges returns ascending lines', () => {
    assert.deepStrictEqual(
      findCoveredLines('ab\ncd\nef\n', [
        [6, 9],
        [0, 1],
      ]),
      [0, 2]
    );
  });

  test('covered lines range starting with blank line at line start counts that line', () => {
    assert.deepStrictEqual(findCoveredLines('a\n\n\nb\n', [[2, 4]]), [1, 2]);
  });

  test('covered lines range starting at file start blank line counts that line', () => {
    assert.deepStrictEqual(findCoveredLines('\n\nx\n', [[0, 2]]), [0, 1]);
  });
}
