import * as assert from 'node:assert';
import {align, Op} from '../aligner';
import {linesOf, untypedRanges} from '../untypedLines';

const ALWAYS_OPTIONAL = () => true;
const ONLY_DELETES_OPTIONAL = (operation: Op) => operation.kind === 'delete';

suite('untypedLines', () => {
  test('untyped ranges typo inside line gives empty range at typo', () => {
    const text = 'a = 1x\nb = 2\n';

    const ranges = untypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, [[5, 5]]);
  });

  test('untyped ranges extra whole line to delete gives no range', () => {
    const text = 'a = 1\nextra\nb = 2\n';

    const ranges = untypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, []);
  });

  test('untyped ranges replaced characters give range of characters to insert', () => {
    const text = 'a = 1\nb = 3\n';

    const ranges = untypedRanges(text, align(text, 'a = 1\nb = 2\n'));

    assert.deepStrictEqual(ranges, [[10, 11]]);
  });

  test('untyped ranges optional delete and insert are both skipped', () => {
    const ranges = untypedRanges(
      'a = 0\n',
      align('a = 0\n', 'a = 1\n'),
      ALWAYS_OPTIONAL
    );

    assert.deepStrictEqual(ranges, []);
  });

  test('untyped ranges optional delete with required paired insert keeps insert range', () => {
    const ranges = untypedRanges(
      'a = 0\n',
      align('a = 0\n', 'a = 1\n'),
      ONLY_DELETES_OPTIONAL
    );

    assert.deepStrictEqual(ranges, [[4, 5]]);
  });

  test('lines of empty range returns line holding it', () => {
    assert.deepStrictEqual(linesOf('ab\ncd\nef\n', [[3, 3]]), [1]);
  });

  test('lines of lone newline range returns line it ends', () => {
    assert.deepStrictEqual(linesOf('ab\ncd\nef\n', [[2, 3]]), [0]);
  });

  test('lines of range starting with mid line newline skips that line', () => {
    assert.deepStrictEqual(linesOf('ab\ncd\nef\n', [[2, 5]]), [1]);
  });

  test('lines of range ending with newline does not count next line', () => {
    assert.deepStrictEqual(linesOf('ab\ncd\nef\n', [[3, 9]]), [1, 2]);
  });

  test('lines of unordered ranges returns ascending lines', () => {
    assert.deepStrictEqual(
      linesOf('ab\ncd\nef\n', [
        [6, 9],
        [0, 1],
      ]),
      [0, 2]
    );
  });

  test('lines of range starting with blank line at line start counts that line', () => {
    assert.deepStrictEqual(linesOf('a\n\n\nb\n', [[2, 4]]), [1, 2]);
  });

  test('lines of range starting at file start blank line counts that line', () => {
    assert.deepStrictEqual(linesOf('\n\nx\n', [[0, 2]]), [0, 1]);
  });
});
