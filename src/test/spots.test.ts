import * as assert from 'node:assert';

import {align, Operation} from '../text_diff/aligner';
import {findSpots, findUntypedRanges} from '../text_diff/spots';

const isAlwaysOptional = () => true;
const isOnlyDeleteOptional = (operation: Operation) =>
  operation.kind === 'delete';

suite('spots', () => {
  registerSpotTests();
  registerUntypedRangeTests();
  registerOptionalUntypedRangeTests();
});

function registerSpotTests(): void {
  test('spots deleted line points to its start', () => {
    const text = 'keep\nremove me\nkeep too\n';

    const result = findSpots(text, align(text, 'keep\nkeep too\n'));

    assert.deepStrictEqual(result, [5]);
  });

  test('spots whole line insert points to end of previous line', () => {
    const result = findSpots('A\nB\n', align('A\nB\n', 'A\nNEW\nB\n'));

    assert.deepStrictEqual(result, [1]);
  });
}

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
