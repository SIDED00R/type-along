import * as assert from 'node:assert';

import {align} from '../aligner';
import {findCommentRanges} from '../comments';
import {judgePractice, Practice} from '../practice';

function readComments(text: string, file: string): string[] {
  return findCommentRanges(text, file).map(([start, end]) =>
    text.slice(start, end)
  );
}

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

suite('comments', () => {
  registerPythonCommentTests();
  registerBlockCommentTests();
  registerJavascriptCommentTests();
  registerKotlinCommentTests();
  registerStyleSheetCommentTests();
  registerHashCommentTests();
  registerPracticeDoneTests();
  registerCommentOnlyEditSpotTests();
  registerCommentMarkerSpotTests();
  registerPracticeRedAndPendingTests();
});

function registerPythonCommentTests(): void {
  test('comment ranges python hash inside string is not comment', () => {
    const comments = readComments('x = "# 아님"  # 주석\n', 'a.py');

    assert.deepStrictEqual(comments, ['# 주석']);
  });

  test('comment ranges python assigned triple quoted string is not comment', () => {
    const comments = readComments('y = """여러 줄\n# 문자열 안"""\n', 'a.py');

    assert.deepStrictEqual(comments, []);
  });

  test('comment ranges python standalone docstring includes string prefix', () => {
    const comments = readComments(
      "def f():\n    r'''함수 설명\n    둘째 줄'''\n",
      'a.py'
    );

    assert.deepStrictEqual(comments, ["r'''함수 설명\n    둘째 줄'''"]);
  });

  test('comment ranges python triple quoted string inside parentheses is not comment', () => {
    const comments = readComments(
      'cursor.execute(\n    """\n    SELECT nmae FROM users\n    """\n)\n',
      'db.py'
    );

    assert.deepStrictEqual(comments, []);
  });
}

function registerBlockCommentTests(): void {
  test('comment ranges closed block comment spans lines', () => {
    const comments = readComments('/* 블록\n주석 */\n', 'a.ts');

    assert.deepStrictEqual(comments, ['/* 블록\n주석 */']);
  });

  test('comment ranges lua unclosed long comment is not line comment either', () => {
    const comments = readComments('--[[ 설명\nx = 1\n', 'a.lua');

    assert.deepStrictEqual(comments, []);
  });
}

function registerJavascriptCommentTests(): void {
  test('comment ranges javascript regex holding escaped slashes is not comment', () => {
    const comments = readComments(
      'const ok = /^https?:\\/\\//.test(u) && a;\n',
      'a.ts'
    );

    assert.deepStrictEqual(comments, []);
  });

  test('comment ranges javascript slash after identifier is division', () => {
    const comments = readComments('const half = a / b; // 나눗셈\n', 'a.js');

    assert.deepStrictEqual(comments, ['// 나눗셈']);
  });

  test('comment ranges javascript slash after return keyword starts regex', () => {
    const comments = readComments(
      'function f(u) { return /^\\/\\//.test(u); } // c\n',
      'a.js'
    );

    assert.deepStrictEqual(comments, ['// c']);
  });

  test('comment ranges javascript slash inside regex character class does not end regex', () => {
    const comments = readComments('const r = /[/"]/; // c\n', 'a.ts');

    assert.deepStrictEqual(comments, ['// c']);
  });

  test('comment ranges javascript backtick stops regex scan', () => {
    const comments = readComments(
      '<p><b>Hi</b> <a href={`/u/${id}`}>x</a></p>;\nconst url = `https://${host}/api`; fetch(url); // 호출\n',
      'a.tsx'
    );

    assert.deepStrictEqual(comments, ['// 호출']);
  });
}

function registerKotlinCommentTests(): void {
  test('comment ranges kotlin raw string backslash does not escape closing quotes', () => {
    const comments = readComments(
      'val p = """C:\\dir\\"""\nval u = """http://x"""; go(2)\n',
      'a.kt'
    );

    assert.deepStrictEqual(comments, []);
  });

  test('comment ranges kotlin standalone triple quoted string is not comment', () => {
    const comments = readComments(
      'val s =\n    """\n    // x\n    """\n',
      'a.kt'
    );

    assert.deepStrictEqual(comments, []);
  });
}

function registerStyleSheetCommentTests(): void {
  test('comment ranges scss unquoted url keeps double slash out and finds comment after it', () => {
    const comments = readComments(
      'a { background: url(http://x/a.png); color: red; } // 끝\n',
      'a.scss'
    );

    assert.deepStrictEqual(comments, ['// 끝']);
  });

  test('comment ranges less uppercase url keeps double slash out', () => {
    const comments = readComments(
      'a { background: URL(http://x/a.png); }\n',
      'a.less'
    );

    assert.deepStrictEqual(comments, []);
  });
}

function registerHashCommentTests(): void {
  test('comment ranges dockerfile hash after code is not comment', () => {
    const comments = readComments(
      '# 기반 이미지\nFROM node # 아님\nRUN echo a#b\n',
      'Dockerfile'
    );

    assert.deepStrictEqual(comments, ['# 기반 이미지']);
  });

  test('comment ranges unknown extension returns no comments', () => {
    const comments = readComments('# 제목\n', 'notes.md');

    assert.deepStrictEqual(comments, []);
  });

  test('comment ranges yaml hash counts only after whitespace', () => {
    const comments = readComments('url: http://a/#x  # 설명\n', 'a.yml');

    assert.deepStrictEqual(comments, ['# 설명']);
  });

  test('comment ranges shell hash at line start is comment', () => {
    const comments = readComments('# 줄 주석\n', 'run.sh');

    assert.deepStrictEqual(comments, ['# 줄 주석']);
  });
}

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
