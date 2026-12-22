import * as assert from 'node:assert';

import {align} from '../text_diff/aligner';
import {findGhost, findNextWord} from '../text_diff/ghost_text';

const GO_FILE = `package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`;

suite('ghost_text', () => {
  registerGhostLineTests();
  registerGhostInsertPositionTests();
  registerGhostContinuationTests();
  registerNextWordTests();
});

function registerGhostLineTests(): void {
  test('ghost on whitespace only cursor line does not jump to indented line below', () => {
    const text = 'x = 1\n    ';
    const target = 'x = 1\ny = 2\n    z = 3';

    const ghost = findGhost(text, align(text, target, 10), 10, 3);

    assert.deepStrictEqual(ghost, {text: 'y = 2\n    z = 3', replaceEnd: 10});
  });

  test('ghost shows cursor line rest plus requested extra lines', () => {
    const ghost = findGhost('', align('', GO_FILE, 0), 0, 2);

    assert.deepStrictEqual(ghost, {
      text: 'package main\n\nimport "fmt"',
      replaceEnd: 0,
    });
  });

  test('ghost negative requested lines shows only cursor line', () => {
    const ghost = findGhost('', align('', 'abc\ndef\n', 0), 0, -1);

    assert.deepStrictEqual(ghost, {text: 'abc', replaceEnd: 0});
  });
}

function registerGhostInsertPositionTests(): void {
  test('ghost at start of line to delete shows replacement', () => {
    const text = 'x\n\tresult := a + b\ny\n';

    const ghost = findGhost(
      text,
      align(text, 'x\n\ttotal := sum(xs)\ny\n', 3),
      3,
      3
    );

    assert.deepStrictEqual(ghost, {text: 'total := sum(xs)', replaceEnd: 3});
  });

  test('ghost at end of previous line slides inserted line left', () => {
    const ghost = findGhost('A\nB\n', align('A\nB\n', 'A\nNEW\nB\n'), 1, 3);

    assert.deepStrictEqual(ghost, {text: '\nNEW', replaceEnd: 1});
  });

  test('ghost past characters that differ from earlier insert shows insert at cursor', () => {
    const text = '\tfmt.Pzint';

    const ghost = findGhost(
      text,
      align(text, '\tfmt.Println("hello")\n}\n', 10),
      10,
      3
    );

    assert.deepStrictEqual(ghost, {text: 'ln("hello")\n}\n', replaceEnd: 10});
  });
}

function registerGhostContinuationTests(): void {
  test('ghost inside auto closed parentheses stops before insert that cannot slide', () => {
    const text = 'fmt.Println()';

    const ghost = findGhost(text, align(text, 'fmt.Println("x")\n', 12), 12, 3);

    assert.deepStrictEqual(ghost, {text: '"x"', replaceEnd: 12});
  });

  test('ghost before auto closed characters covers them up to the next insert', () => {
    const text = '\tfmt.Println("hello")';
    const target = '\tfmt.Println("hello")\n}\n';

    const ghost = findGhost(text, align(text, target, 19), 19, 3);

    assert.deepStrictEqual(ghost, {text: '")\n}\n', replaceEnd: 21});
  });

  test('ghost on partly typed new line before existing line continues that line', () => {
    const text = 'func A() {\n\tret\nfunc B() {}\n';
    const target = 'func A() {\n\treturn 1\n}\n\nfunc B() {}\n';

    const ghost = findGhost(text, align(text, target, 15), 15, 3);

    assert.deepStrictEqual(ghost, {text: 'urn 1\n}\n', replaceEnd: 15});
  });

  test('ghost document equal to target returns undefined', () => {
    const ghost = findGhost(GO_FILE, align(GO_FILE, GO_FILE, 0), 0, 3);

    assert.strictEqual(ghost, undefined);
  });
}

function registerNextWordTests(): void {
  test('next word typed fragment joins ghost word characters', () => {
    const text = '    s';

    const word = findNextWord(text, align(text, '    scores = [90]\n', 5), 5);

    assert.deepStrictEqual(word, {start: 4, end: 5, word: 'scores'});
  });

  test('next word characters after cursor extend replace range to their end', () => {
    const text = 'total = cou';

    const word = findNextWord(text, align(text, 'total = count\n', 9), 9);

    assert.deepStrictEqual(word, {start: 8, end: 11, word: 'count'});
  });

  test('next word ghost word already typed after cursor returns undefined', () => {
    const text = 'fmt.Println';

    const word = findNextWord(text, align(text, 'fmt.Println("x")\n', 9), 9);

    assert.strictEqual(word, undefined);
  });

  test('next word typo in typed fragment returns undefined', () => {
    const text = '    sx';

    const word = findNextWord(text, align(text, '    scores = [90]\n', 6), 6);

    assert.strictEqual(word, undefined);
  });
}
