import * as assert from 'node:assert';

import {align, Operation} from '../aligner';
import {findCoveredLines, findUntypedRanges} from '../untyped_lines';

const isAlwaysOptional = () => true;
const isOnlyDeleteOptional = (operation: Operation) =>
  operation.kind === 'delete';

suite('untyped_lines', () => {
  registerUntypedRangeTests();
  registerOptionalUntypedRangeTests();
  registerCoveredLineTests();
});

function registerUntypedRangeTests(): void {
  test('untyped ranges typo inside line gives empty range at typo', () => {
    const text = 'a = 1x\nb = 2\n';

    const ranges = findUntypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, [[5, 5]]);
  });

  test('untyped ranges extra whole line to delete gives no range', () => {
    const text = 'a = 1\nextra\nb = 2\n';

    const ranges = findUntypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, []);
  });

  test('untyped ranges replaced characters give range of characters to insert', () => {
    const text = 'a = 1\nb = 3\n';

    const ranges = findUntypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, [[10, 11]]);
  });
}

function registerOptionalUntypedRangeTests(): void {
  test('untyped ranges optional delete and insert are both skipped', () => {
    const ranges = findUntypedRanges(
      'a = 0\n',
      align('a = 0\n', 'a = 1\n'),
      isAlwaysOptional
    );

    assert.deepStrictEqual(ranges, []);
  });

  test('untyped ranges optional delete with required paired insert keeps insert range', () => {
    const ranges = findUntypedRanges(
      'a = 0\n',
      align('a = 0\n', 'a = 1\n'),
      isOnlyDeleteOptional
    );

    assert.deepStrictEqual(ranges, [[4, 5]]);
  });
}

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
