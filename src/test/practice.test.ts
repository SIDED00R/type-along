import * as assert from 'node:assert';

import {align} from '../text_diff/aligner';
import {findCommentRanges} from '../text_diff/comments';
import {judgePractice, Practice} from '../text_diff/practice';

function judgePython(text: string, target: string): Practice {
  return judgePractice({
    documentText: text,
    target,
    operations: align(text, target),
    documentComments: findCommentRanges(text, 'a.py'),
    targetComments: findCommentRanges(target, 'a.py'),
  });
}

function readRedTexts(text: string, target: string): string[] {
  return judgePython(text, target).red.map(([start, end]) =>
    text.slice(start, end)
  );
}

suite('practice', () => {
  registerPracticeDoneTests();
  registerCommentOnlyEditSpotTests();
  registerCommentMarkerSpotTests();
  registerPracticeRedAndPendingTests();
});

function registerPracticeDoneTests(): void {
  test('practice skipped comment lines and docstrings count as done', () => {
    const practice = judgePython(
      'x = 1\ny = 2\n',
      '# 설명\nx = 1\n"""독스트링"""\ny = 2\n'
    );

    assert.deepStrictEqual(practice, {
      done: true,
      spots: [],
      red: [],
      pending: [],
    });
  });

  test('practice trailing comment removed with its spaces counts as done', () => {
    const practice = judgePython('x = 1  # note\n', 'x = 1\n');

    assert.deepStrictEqual(practice, {
      done: true,
      spots: [],
      red: [],
      pending: [],
    });
  });

  test('practice blank line difference outside comments is not done', () => {
    const practice = judgePython(
      '# c\nx = 1\ny = 2\n',
      '# c\nx = 1\n\ny = 2\n'
    );

    assert.strictEqual(practice.done, false);
  });
}

function registerCommentOnlyEditSpotTests(): void {
  test('practice edited trailing comment is not a spot', () => {
    const practice = judgePython(
      'x = 1  # 둘\nz = 0\n',
      'x = 1  # 하나\nz = 9\n'
    );

    assert.deepStrictEqual(practice.spots, [15]);
  });

  test('practice text added inside existing comment line is not a spot', () => {
    const practice = judgePython('# 하\nx = 0\n', '# 하나\nx = 1\n');

    assert.deepStrictEqual(practice.spots, [8]);
  });

  test('practice comment line removed by llm is not a spot', () => {
    const practice = judgePython('# 낡은 설명\nx = 0\n', 'x = 1\n');

    assert.deepStrictEqual(practice.spots, [12]);
  });

  test('practice comment line added by llm is not a spot', () => {
    const practice = judgePython('x = 0\n', '# 설명\nx = 1\n');

    assert.deepStrictEqual(practice.spots, [4]);
  });
}

function registerCommentMarkerSpotTests(): void {
  test('practice removing only comment marker beside other code change remains a spot', () => {
    const practice = judgePython(
      'a = 0\n# x = 1\nb = 2\n',
      'a = 9\nx = 1\nb = 2\n'
    );

    assert.deepStrictEqual(practice.spots, [4, 6]);
  });

  test('practice adding only comment marker beside other code change remains a spot', () => {
    const practice = judgePython(
      'a = 0\nx = 1\nb = 2\n',
      'a = 9\n# x = 1\nb = 2\n'
    );

    assert.deepStrictEqual(practice.spots, [4, 6]);
  });

  test('practice indentation difference of comment line only is not a spot', () => {
    const practice = judgePython(
      'def f():\n      # c\n    x = 1\ny = 0\n',
      'def f():\n    # c\n    x = 1\ny = 9\n'
    );

    assert.deepStrictEqual(practice.spots, [33]);
  });
}

function registerPracticeRedAndPendingTests(): void {
  test('practice typo inside comment is not red while code typo is', () => {
    const red = readRedTexts(
      'x = 1  # 둘둘\nz = 1\n',
      'x = 1  # 하나\nz = 0\n'
    );

    assert.deepStrictEqual(red, ['1']);
  });

  test('practice comment marker to remove is red', () => {
    const red = readRedTexts(
      'a = 0\n# x = 1\nb = 2\n',
      'a = 0\nx = 1\nb = 2\n'
    );

    assert.deepStrictEqual(red, ['# ']);
  });

  test('practice only comment differences left without done counts comments as red', () => {
    const red = readRedTexts('x = 1\n# note\ny = 2\n', 'x = 1\n\ny = 2\n');

    assert.deepStrictEqual(red, ['# note']);
  });

  test('practice pending excludes comment only edits', () => {
    const practice = judgePython('x = 0\n', '# 설명\nx = 1\n');

    assert.deepStrictEqual(practice.pending, [[9, 10]]);
  });
}
