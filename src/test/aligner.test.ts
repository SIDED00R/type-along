import * as assert from 'node:assert';

import {
  align,
  findTargetOffset,
  matchFinalNewline,
  normalizeLineEndings,
} from '../text_diff/aligner';
import {listDeleteRanges} from '../text_diff/spots';

const MAIN_PYTHON = `from calc import add, average


def main():
    scores = [90, 85, 77]
    print("Sum:", add(scores[0], scores[1]))
    print("Average:", average(scores))


if __name__ == "__main__":
    main()
`;

/** MAIN_PYTHON 을 if 줄 첫 글자까지 친 문서. 자동 들여쓰기가 남긴 네 칸 뒤에 i 를 쳤다. */
const MAIN_PYTHON_TYPING_IF = `from calc import add, average


def main():
    scores = [90, 85, 77]
    print("Sum:", add(scores[0], scores[1]))
    print("Average:", average(scores))


    i`;

function readRedTexts(text: string, target: string, cursor?: number): string[] {
  return listDeleteRanges(align(text, target, cursor)).map(([start, end]) =>
    text.slice(start, end)
  );
}

function readInsertedTexts(text: string, target: string): string[] {
  return align(text, target).flatMap(operation =>
    operation.kind === 'insert' ? [operation.text] : []
  );
}

suite('aligner', () => {
  registerAlignEditTests();
  registerAlignCursorTests();
  registerAlignPairingTests();
  registerAlignSurrogateTests();
  registerTargetOffsetTests();
  registerLineEndingTests();
});

function registerAlignEditTests(): void {
  test('align typed first character after auto indent marks only leftover indent red', () => {
    const red = readRedTexts(MAIN_PYTHON_TYPING_IF, MAIN_PYTHON, 161);

    assert.deepStrictEqual(red, ['    ']);
  });

  test('align cursor inside indentation keeps red same as without cursor', () => {
    const text = 'def f():\n        a = 1\n        b = 2\n        z = 0\n';

    const red = readRedTexts(text, 'def f():\n    a = 1\n    b = 2\n', 13);

    assert.deepStrictEqual(red, ['    ', '    ', '        z = 0\n']);
  });

  test('align typo inside word marks only wrong character red', () => {
    const red = readRedTexts('\tfmt.Pzint', '\tfmt.Println("hello")\n}\n');

    assert.deepStrictEqual(red, ['z']);
  });

  test('align deleted line marks whole line red', () => {
    const red = readRedTexts('keep\nremove me\nkeep too\n', 'keep\nkeep too\n');

    assert.deepStrictEqual(red, ['remove me\n']);
  });

  test('align line replaced with different code marks whole old content red', () => {
    const red = readRedTexts(
      'x\n\tresult := a + b\ny\n',
      'x\n\ttotal := sum(xs)\ny\n'
    );

    assert.deepStrictEqual(red, ['result := a + b']);
  });
}

function registerAlignCursorTests(): void {
  test('align cursor before auto closed brackets keeps them out of red', () => {
    const red = readRedTexts('x := f(g())', 'x := f(g(xyz), abc)\n', 9);

    assert.deepStrictEqual(red, []);
  });

  test('align typo before cursor stays red with auto closed bracket after cursor', () => {
    const red = readRedTexts('x := f(ax)', 'x := f(abc)\n', 9);

    assert.deepStrictEqual(red, ['x']);
  });

  test('align cursor before auto closed brace splits line and keeps brace out of red', () => {
    const red = readRedTexts(
      'func main() {}',
      'func main() {\n\tfmt.Println("hello")\n}',
      13
    );

    assert.deepStrictEqual(red, []);
  });
}

function registerAlignPairingTests(): void {
  test('align removed line beside edited line pairs edited line by similarity', () => {
    const red = readRedTexts(
      'a\nold_line_to_delete()\nvalue = compute(x)\nb\n',
      'a\nvalue = compute(x, y)\nb\n'
    );

    assert.deepStrictEqual(red, ['old_line_to_delete()\n']);
  });

  test('align added line before edited line inserts it whole and edits the rest', () => {
    const inserted = readInsertedTexts(
      "import { a } from 'a'\n",
      "import { z } from 'z'\nimport { a, c } from 'a'\n"
    );

    assert.deepStrictEqual(inserted, ["import { z } from 'z'\n", ', c']);
  });

  test('align equal removed and added line counts pairs lines in order', () => {
    const red = readRedTexts(
      'x\nfoo(1)\nbar(1)\ny\n',
      'x\nbar(2)\nfoo(2)\ny\n'
    );

    assert.deepStrictEqual(red, ['foo', '1', 'bar', '1']);
  });

  test('align line similarity counts shared newline', () => {
    const red = readRedTexts('a\nba\n', 'b\nb\nb\n');

    assert.deepStrictEqual(red, ['a', 'a']);
  });

  test('align similarity tie pairs earlier line', () => {
    const inserted = readInsertedTexts('a = 1\n', 'a = 2\na = 3\n');

    assert.deepStrictEqual(inserted, ['2', 'a = 3\n']);
  });
}

function registerAlignSurrogateTests(): void {
  test('align emoji sharing high surrogate keeps the pair whole', () => {
    const red = readRedTexts('x\u{1F600}y\n', 'x\u{1F603}y\n');

    assert.deepStrictEqual(red, ['\u{1F600}']);
  });

  test('align emoji sharing low surrogate keeps the pair whole', () => {
    const red = readRedTexts('- \u{1F300}\n', '- \u{1F700}\n');

    assert.deepStrictEqual(red, ['\u{1F300}']);
  });
}

function registerTargetOffsetTests(): void {
  test('target offset at insert position returns insert start', () => {
    const operations = align('a\nd\n', 'a\nb\nc\nd\n');

    assert.strictEqual(findTargetOffset(operations, 2), 2);
  });

  test('target offset inside equal after insert adds inserted length', () => {
    const operations = align('a\nd\n', 'a\nb\nc\nd\n');

    assert.strictEqual(findTargetOffset(operations, 3), 7);
  });

  test('target offset inside delete returns delete position', () => {
    const operations = align('x = 99\n', 'x = 1\n');

    assert.strictEqual(findTargetOffset(operations, 5), 4);
  });
}

function registerLineEndingTests(): void {
  test('normalize line endings converts CRLF to LF', () => {
    const text = normalizeLineEndings(
      'package main\r\n\r\nfunc main() {\r\n\tfmt.Pr'
    );

    assert.strictEqual(text, 'package main\n\nfunc main() {\n\tfmt.Pr');
  });

  test('match final newline drops target final newline when document has none', () => {
    assert.strictEqual(
      matchFinalNewline('package main\n', 'package main'),
      'package main'
    );
  });

  test('match final newline adds final newline when document has one', () => {
    assert.strictEqual(
      matchFinalNewline('package main', 'package main\n'),
      'package main\n'
    );
  });

  test('match final newline keeps empty target of deleted file empty', () => {
    assert.strictEqual(matchFinalNewline('', 'todo\n'), '');
  });
}
