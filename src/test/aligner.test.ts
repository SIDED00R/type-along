import * as assert from 'node:assert';
import {
  align,
  deleteRanges,
  ghostAt,
  matchFinalNewline,
  nextSpot,
  nextWordAt,
  normalizeLineEndings,
  offsetAt,
  positionAt,
  spots,
  targetOffsetAt,
} from '../aligner';

const GO_FILE = `package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`;

function ghost(
  doc: string,
  target: string,
  cursor: number,
  extraLines = 3
): string | undefined {
  return ghostAt(doc, align(doc, target, cursor), cursor, extraLines)?.text;
}

function red(doc: string, target: string, cursor?: number): string[] {
  return deleteRanges(align(doc, target, cursor)).map(([start, end]) =>
    doc.slice(start, end)
  );
}

function inserted(doc: string, target: string, cursor?: number): string[] {
  return align(doc, target, cursor).flatMap(op =>
    op.kind === 'insert' ? [op.text] : []
  );
}

function nextWord(
  doc: string,
  target: string,
  cursor: number
): ReturnType<typeof nextWordAt> {
  return nextWordAt(doc, align(doc, target, cursor), cursor);
}

/**
 * 화면만 보고 따라 치는 사용자. 커서 앞이 빨강이면 지우고, 회색 글자가 있으면 첫 글자를 치고
 * (이미 있는 글자를 덮는 회색 글자면 커서만 옮긴다), 커서 자리가 빨강이면 지우고, 아무것도 없으면 다음 칠 곳으로 간다.
 */
function follow(
  start: string,
  target: string,
  limit: number
): {done: boolean; steps: number} {
  let doc = start;
  let cursor = spots(doc, align(doc, target))[0] ?? 0;
  for (let steps = 0; steps < limit; steps++) {
    if (doc === target) {
      return {done: true, steps};
    }
    const ops = align(doc, target, cursor);
    const ghostResult = ghostAt(doc, ops, cursor, 3);
    if (ops.some(op => op.kind === 'delete' && op.end === cursor)) {
      doc = doc.slice(0, cursor - 1) + doc.slice(cursor);
      cursor--;
    } else if (ghostResult && ghostResult.text !== '') {
      if (ghostResult.replaceEnd === cursor) {
        doc = doc.slice(0, cursor) + ghostResult.text[0] + doc.slice(cursor);
      }
      cursor++;
    } else if (ops.some(op => op.kind === 'delete' && op.start === cursor)) {
      doc = doc.slice(0, cursor) + doc.slice(cursor + 1);
    } else {
      const next = nextSpot(spots(doc, ops), cursor);
      if (next === undefined || next === cursor) {
        break;
      }
      cursor = next;
    }
  }
  return {done: doc === target, steps: limit};
}

/**
 * VS Code 의 파이썬 Enter 를 흉내 낸다. 공백뿐인 줄은 비우고, 새 줄은 커서 줄의 들여쓰기를 따르되
 * : 로 끝나면 4칸 더, return 같은 줄이면 4칸 덜 들여쓴다.
 */
function pressEnter(
  doc: string,
  cursor: number
): {doc: string; cursor: number} {
  const lineStart = doc.lastIndexOf('\n', cursor - 1) + 1;
  const lineEnd =
    doc.indexOf('\n', cursor) === -1 ? doc.length : doc.indexOf('\n', cursor);
  const before = doc.slice(lineStart, cursor);
  let indent = /^[ \t]*/.exec(before)![0];
  if (/:\s*$/.test(before)) {
    indent += '    ';
  } else if (/^\s*(return|raise|pass|break|continue)\b/.test(before)) {
    indent = indent.slice(4);
  }
  const head =
    doc.slice(lineStart, lineEnd).trim() === ''
      ? doc.slice(0, lineStart)
      : doc.slice(0, cursor);
  const typed = `${head}\n${indent}`;
  return {doc: typed + doc.slice(cursor), cursor: typed.length};
}

/**
 * 자동 들여쓰기가 있는 편집기에서 화면만 보고 따라 치는 사용자.
 * 커서 줄에 보이는 빨강이 있으면 지우고, 회색 글자가 있으면 첫 글자를 친다(줄바꿈은 pressEnter).
 * 커서 앞이 공백뿐일 때 그 공백 안에 다 들어가는 빨강은 보이지 않는다(decorations.ts 의 자동 들여쓰기 규칙).
 */
function followWithAutoIndent(
  start: string,
  target: string,
  limit: number
): {done: boolean; red: string[]} {
  let doc = start;
  let cursor = spots(doc, align(doc, target))[0] ?? 0;
  const removed: string[] = [];
  for (let steps = 0; steps < limit; steps++) {
    const answer = matchFinalNewline(target, doc);
    if (doc === answer) {
      return {done: true, red: removed};
    }
    const ops = align(doc, answer, cursor);
    const lineStart = doc.lastIndexOf('\n', cursor - 1) + 1;
    const lineEnd =
      doc.indexOf('\n', cursor) === -1 ? doc.length : doc.indexOf('\n', cursor);
    const pendingIndent = doc.slice(lineStart, cursor).trim() === '';
    const visibleRed = ops.find(
      op =>
        op.kind === 'delete' &&
        op.start >= lineStart &&
        op.start <= lineEnd &&
        !(pendingIndent && op.end <= cursor)
    );
    const ghostResult = ghostAt(doc, ops, cursor, 3);
    if (visibleRed?.kind === 'delete') {
      removed.push(doc.slice(visibleRed.start, visibleRed.end));
      doc = doc.slice(0, visibleRed.start) + doc.slice(visibleRed.end);
      if (visibleRed.start < cursor) {
        cursor -= Math.min(cursor, visibleRed.end) - visibleRed.start;
      }
    } else if (ghostResult && ghostResult.text !== '') {
      if (ghostResult.replaceEnd !== cursor) {
        cursor++;
      } else if (ghostResult.text[0] === '\n') {
        ({doc, cursor} = pressEnter(doc, cursor));
      } else {
        doc = doc.slice(0, cursor) + ghostResult.text[0] + doc.slice(cursor);
        cursor++;
      }
    } else {
      const next = nextSpot(spots(doc, ops), cursor);
      if (next === undefined || next === cursor) {
        break;
      }
      cursor = next;
    }
  }
  return {done: false, red: removed};
}

const MAIN_PY = `from calc import add, average


def main():
    scores = [90, 85, 77]
    print("Sum:", add(scores[0], scores[1]))
    print("Average:", average(scores))


if __name__ == "__main__":
    main()
`;

suite('aligner', () => {
  test('자동 들여쓰기된 빈 줄은 들여쓰기가 같은 아래 줄과 짝짓지 않는다: 들여쓰기 없는 다음 줄이 회색 글자', () => {
    const head = MAIN_PY.slice(0, MAIN_PY.indexOf('\n\n\nif'));
    assert.strictEqual(
      ghost(`${head}\n    `, MAIN_PY, head.length + 5),
      '\n\nif __name__ == "__main__":\n    main()'
    );
    const atIf = `${head}\n\n\n    `;
    const answer = matchFinalNewline(MAIN_PY, atIf);
    assert.strictEqual(
      ghost(atIf, answer, atIf.length),
      'if __name__ == "__main__":\n    main()'
    );
  });

  test('자동 들여쓰기 뒤 들여쓰기 없는 줄의 첫 글자를 치면 그 글자는 맞고 남는 들여쓰기만 빨강', () => {
    const head = MAIN_PY.slice(0, MAIN_PY.indexOf('\n\n\nif'));
    const doc = `${head}\n\n\n    i`;
    assert.deepStrictEqual(red(doc, MAIN_PY, doc.length), ['    ']);
    assert.strictEqual(
      ghost(doc, MAIN_PY, doc.length, 0),
      'f __name__ == "__main__":'
    );
  });

  test('들여쓰기 없는 줄을 칠 차례에 Tab 을 눌러도 회색 글자가 들여쓴 아래 줄로 건너뛰지 않는다', () => {
    const doc = 'x = 1\n    ';
    assert.strictEqual(
      ghost(
        doc,
        matchFinalNewline('x = 1\ny = 2\n    z = 3\n', doc),
        doc.length
      ),
      'y = 2\n    z = 3'
    );
  });

  test('자동 들여쓰기 편집기에서 화면만 보고 따라 치면 완료되고, 지우는 빨강은 들여쓰기 공백뿐이다', () => {
    const cases: Array<[string, string, string]> = [
      ['새 파이썬 파일', '', MAIN_PY],
      [
        '파이썬 함수 추가',
        'def add(a, b):\n    return a + b\n',
        'def add(a, b):\n    return a + b\n\n\ndef average(numbers):\n    if not numbers:\n' +
          '        raise ValueError("cannot average an empty list")\n    return sum(numbers) / len(numbers)\n',
      ],
    ];
    for (const [name, start, target] of cases) {
      const result = followWithAutoIndent(
        start,
        target,
        (start.length + target.length) * 4 + 50
      );
      assert.ok(result.done, `${name}: 완료되지 않음`);
      assert.ok(
        result.red.every(text => text.trim() === ''),
        `${name}: 공백이 아닌 빨강을 지움 ${JSON.stringify(result.red)}`
      );
    }
  });

  test('들여쓰기가 바뀐 덩어리에서 모든 칠 곳의 빨강은 커서 없는 판정과 같다', () => {
    const cases: Array<[string, string, string]> = [
      [
        '들여쓰기 줄이기',
        'def f():\n        a = 1\n        b = 2\n        z = 0\n',
        'def f():\n    a = 1\n    b = 2\n',
      ],
      [
        'if 걷어 내기',
        'def f():\n    if c:\n        a = 1\n        b = 2\n',
        'def f():\n    a = 1\n    b = 2\n',
      ],
      [
        'try 걷어 내기',
        'def f():\n    try:\n        run()\n        stop()\n    except E:\n        pass\n',
        'def f():\n    run()\n    stop()\n',
      ],
      [
        'Go if 걷어 내기',
        'func f() {\n\tif ok {\n\t\trun()\n\t\tstop()\n\t}\n}\n',
        'func f() {\n\trun()\n\tstop()\n}\n',
      ],
    ];
    for (const [name, base, target] of cases) {
      for (const spot of spots(base, align(base, target))) {
        assert.deepStrictEqual(
          red(base, target, spot),
          red(base, target),
          `${name}: 칠 곳 ${spot}`
        );
      }
    }
  });

  test('다음 단어: 친 조각과 회색 글자의 단어 글자를 이어 정답 단어 하나를 낸다', () => {
    const target = '    scores = [90]\n';
    assert.deepStrictEqual(nextWord('    s', target, 5), {
      start: 4,
      end: 5,
      word: 'scores',
    });
    assert.deepStrictEqual(nextWord('    ', target, 4), {
      start: 4,
      end: 4,
      word: 'scores',
    });
    assert.deepStrictEqual(nextWord('os.', 'os.path\n', 3), {
      start: 3,
      end: 3,
      word: 'path',
    });
    assert.deepStrictEqual(nextWord('add()', 'add(scores)\n', 4), {
      start: 4,
      end: 4,
      word: 'scores',
    });
  });

  test('다음 단어: 커서 뒤에 그 단어 글자가 이미 있으면 그 끝까지를 바꿀 범위로 낸다', () => {
    assert.deepStrictEqual(nextWord('total = cou', 'total = count\n', 9), {
      start: 8,
      end: 11,
      word: 'count',
    });
    assert.strictEqual(
      nextWord('fmt.Println', 'fmt.Println("x")\n', 9),
      undefined
    );
  });

  test('다음 단어: 친 조각에 틀린 글자가 있거나 단어를 다 쳤으면 내지 않는다', () => {
    const target = '    scores = [90]\n';
    assert.strictEqual(nextWord('    sx', target, 6), undefined);
    assert.strictEqual(nextWord('    scores', target, 10), undefined);
    assert.strictEqual(nextWord('    scores ', target, 11), undefined);
  });

  test('새 파일을 처음부터 순서대로 친다: 매 글자마다 남은 코드가 회색 글자, 빨강 없음', () => {
    for (let typed = 0; typed <= GO_FILE.length; typed++) {
      const doc = GO_FILE.slice(0, typed);
      const remaining = GO_FILE.slice(typed);
      const expected =
        remaining === ''
          ? undefined
          : remaining.split('\n').slice(0, 4).join('\n');
      assert.strictEqual(
        ghost(doc, GO_FILE, typed),
        expected,
        `${typed}글자 친 뒤`
      );
      assert.deepStrictEqual(red(doc, GO_FILE), [], `${typed}글자 친 뒤`);
    }
    assert.deepStrictEqual(spots(GO_FILE, align(GO_FILE, GO_FILE)), []);
  });

  test('회색 글자는 커서 줄 나머지와 다음 N줄까지만', () => {
    assert.strictEqual(ghost('', GO_FILE, 0, 0), 'package main');
    assert.strictEqual(
      ghost('', GO_FILE, 0, 2),
      'package main\n\nimport "fmt"'
    );
    assert.strictEqual(ghost('pack', GO_FILE, 4, 1), 'age main\n');
  });

  test('괄호 자동 닫기 뒤 안쪽을 친다', () => {
    const target = 'fmt.Println("x")\n';
    const doc = 'fmt.Println()';
    assert.strictEqual(ghost(doc, target, 'fmt.Println('.length), '"x"');
    assert.deepStrictEqual(red(doc, target), []);
    const quotes = 'fmt.Println("")';
    assert.strictEqual(ghost(quotes, target, 'fmt.Println("'.length), 'x');
  });

  test('한 글자 틀리고 계속 친다: 빨강 1개, 회색 글자는 틀린 글자 뒤 커서에', () => {
    const typo = '\tfmt.Pzint';
    const target = `${'\tfmt.Println("hello")'}\n}\n`;
    assert.deepStrictEqual(red(typo, target), ['z']);
    assert.strictEqual(ghost(typo, target, typo.length), 'ln("hello")\n}\n');
    const justTyped = '\tfmt.Pz';
    assert.deepStrictEqual(red(justTyped, target), ['z']);
    assert.strictEqual(
      ghost(justTyped, target, justTyped.length),
      'rintln("hello")\n}\n'
    );
    const fixed = '\tfmt.P';
    assert.deepStrictEqual(red(fixed, target), []);
  });

  test('틀린 글자가 정답 뒤쪽의 같은 글자와 맞춰지지 않는다', () => {
    const target = 'func main() {\n\tfmt.Println("zebra")\n}\n';
    const doc = 'func main() {\n\tz';
    assert.deepStrictEqual(red(doc, target), ['z']);
    assert.strictEqual(
      ghost(doc, target, doc.length),
      'fmt.Println("zebra")\n}\n'
    );
  });

  test('자동완성으로 단어가 통째로 들어간다', () => {
    const target = '\tfmt.Println("hello")\n';
    const doc = '\tfmt.Println';
    assert.deepStrictEqual(red(doc, target), []);
    assert.strictEqual(ghost(doc, target, doc.length), '("hello")\n');
    const wrongWord = '\tfmt.Printf';
    assert.deepStrictEqual(red(wrongWord, target), ['f']);
  });

  test('수정된 파일에 떨어진 덩어리가 2개 있다: 다음 칠 곳으로 차례로 간다', () => {
    const base = 'a\nb\nc\nd\ne\n';
    const target = 'a\nb\nX\nc\nd\nY\ne\n';
    const ops = align(base, target);
    const places = spots(base, ops);
    assert.deepStrictEqual(
      places.map(offset => positionAt(base, offset)),
      [
        {line: 1, character: 1},
        {line: 3, character: 1},
      ]
    );
    assert.strictEqual(ghostAt(base, ops, places[0], 3)?.text, '\nX');
    assert.strictEqual(nextSpot(places, 0), places[0]);
    assert.strictEqual(nextSpot(places, places[0]), places[1]);
    assert.strictEqual(nextSpot(places, places[1]), places[0]);
    const afterEnter = 'a\nb\n\nc\nd\ne\n';
    assert.strictEqual(ghost(afterEnter, target, 4), 'X');
  });

  test('LLM이 줄을 지웠다: 지울 줄이 빨강, 지우면 완료', () => {
    const base = 'keep\nremove me\nkeep too\n';
    const target = 'keep\nkeep too\n';
    assert.deepStrictEqual(red(base, target), ['remove me\n']);
    assert.deepStrictEqual(spots(base, align(base, target)), [5]);
    assert.deepStrictEqual(red(target, target), []);
  });

  test('LLM이 줄 내용을 다른 코드로 바꿨다: 빨강이 글자 사이로 흩어지지 않는다', () => {
    const base = 'x\n\tresult := a + b\ny\n';
    const target = 'x\n\ttotal := sum(xs)\ny\n';
    assert.deepStrictEqual(red(base, target), ['result := a + b']);
    const place = spots(base, align(base, target))[0];
    assert.deepStrictEqual(red(base, target, place), ['result := a + b']);
    assert.strictEqual(ghost(base, target, place), 'total := sum(xs)');
  });

  test('줄 시작에 줄을 통째로 넣을 곳은 앞 줄 끝에서 회색 글자가 다음 줄로 보인다', () => {
    const base = 'A\nB\n';
    const target = 'A\nNEW\nB\n';
    const ops = align(base, target);
    assert.deepStrictEqual(spots(base, ops), [1]);
    assert.deepStrictEqual(ghostAt(base, ops, 1, 3), {
      text: '\nNEW',
      replaceEnd: 1,
    });
    assert.deepStrictEqual(ghostAt(base, ops, 2, 3), {
      text: 'NEW\n',
      replaceEnd: 2,
    });
  });

  test('자동으로 닫힌 글자 앞 커서: 그 글자를 덮어 다음 칠 코드까지 회색 글자', () => {
    const doc = 'package main\n\nimport "fmt"';
    const cursor = doc.length - 1;
    const result = ghostAt(doc, align(doc, GO_FILE, cursor), cursor, 1);
    assert.deepStrictEqual(result, {text: '"\n', replaceEnd: doc.length});
    const call = '\tfmt.Println("hello")';
    const target = `${call}\n}\n`;
    const beforeClosers = call.length - 2;
    assert.deepStrictEqual(
      ghostAt(call, align(call, target, beforeClosers), beforeClosers, 3),
      {text: '")\n}\n', replaceEnd: call.length}
    );
  });

  test('자동으로 닫힌 따옴표와 괄호는 빨강이 아니다', () => {
    const target = 'package main\n\nimport "fmt"\n';
    const doc = 'package main\n\nimport ""';
    const cursor = doc.length - 1;
    assert.deepStrictEqual(red(doc, target, cursor), []);
    assert.strictEqual(ghost(doc, target, cursor), 'fmt');
    const nested = 'x := f(g())';
    const nestedTarget = 'x := f(g(xyz), abc)\n';
    const inner = 'x := f(g('.length;
    assert.deepStrictEqual(red(nested, nestedTarget, inner), []);
    assert.strictEqual(ghost(nested, nestedTarget, inner), 'xyz');
  });

  test('커서 앞에서 틀린 글자는 커서가 있어도 빨강', () => {
    const target = 'func main() {\n\tfmt.Println("zebra")\n}\n';
    const doc = 'func main() {\n\tz';
    assert.deepStrictEqual(red(doc, target, doc.length), ['z']);
    const typoBeforeCloser = 'x := f(ax)';
    assert.deepStrictEqual(
      red(typoBeforeCloser, 'x := f(abc)\n', 'x := f(ax'.length),
      ['x']
    );
  });

  test('기존 줄 앞에 새 줄을 치는 중이면 커서에 회색 글자, 기존 줄은 그대로', () => {
    const target = 'func A() {\n\treturn 1\n}\n\nfunc B() {}\n';
    const doc = 'func A() {\n\tret\nfunc B() {}\n';
    const cursor = 'func A() {\n\tret'.length;
    assert.deepStrictEqual(red(doc, target), []);
    const text = ghost(doc, target, cursor);
    assert.strictEqual(text, 'urn 1\n}\n');
    assert.strictEqual(doc.slice(0, cursor) + text + doc.slice(cursor), target);
  });

  test('CRLF 파일: 줄바꿈을 맞추면 LF 와 같게 판정하고 위치도 같다', () => {
    const crlf = 'package main\r\n\r\nfunc main() {\r\n\tfmt.Pr';
    const doc = normalizeLineEndings(crlf);
    const target = normalizeLineEndings(
      GO_FILE.replace(/\n/g, '\r\n').replace('import "fmt"\r\n\r\n', '')
    );
    assert.deepStrictEqual(red(doc, target), []);
    const cursor = offsetAt(doc, {line: 3, character: 7});
    assert.strictEqual(cursor, doc.length);
    assert.strictEqual(ghost(doc, target, cursor), 'intln("hello")\n}\n');
    assert.deepStrictEqual(positionAt(doc, cursor), {line: 3, character: 7});
  });

  test('파일 끝 줄바꿈 하나는 차이로 보지 않는다', () => {
    const withoutFinalNewline = GO_FILE.slice(0, -1);
    assert.strictEqual(
      matchFinalNewline(GO_FILE, withoutFinalNewline),
      withoutFinalNewline
    );
    assert.strictEqual(
      matchFinalNewline(withoutFinalNewline, GO_FILE),
      GO_FILE
    );
    assert.strictEqual(
      matchFinalNewline('', 'todo\n'),
      '',
      '지울 파일의 빈 정답은 그대로'
    );
    const extraBlankLine = `${GO_FILE}\n`;
    assert.deepStrictEqual(
      red(extraBlankLine, matchFinalNewline(GO_FILE, extraBlankLine)),
      ['\n']
    );
  });

  test('마지막 빈 줄의 커서: Enter 뒤 회색 글자는 다음 줄부터', () => {
    const doc = 'package main\n';
    const target = matchFinalNewline(GO_FILE, doc);
    const cursor = offsetAt(doc, {line: 1, character: 0});
    assert.strictEqual(cursor, doc.length);
    assert.strictEqual(
      ghost(doc, target, cursor),
      '\nimport "fmt"\n\nfunc main() {'
    );
  });

  test('{ 를 쳐서 닫힌 } 는 빨강이 아니고, 회색 글자가 } 앞 줄들로 보인다', () => {
    const doc = 'package main\n\nimport "fmt"\n\nfunc main() {}';
    const target = matchFinalNewline(GO_FILE, doc);
    const cursor = doc.length - 1;
    assert.deepStrictEqual(red(doc, target, cursor), []);
    assert.strictEqual(
      ghost(doc, target, cursor),
      '\n\tfmt.Println("hello")\n'
    );
    assert.deepStrictEqual(
      red(doc, target),
      ['}'],
      '커서를 모르면 줄끼리 짝지어 } 를 빨강으로 본다'
    );
  });

  test('완료: 문서와 정답이 같으면 칠 곳이 없다', () => {
    assert.deepStrictEqual(spots(GO_FILE, align(GO_FILE, GO_FILE)), []);
    assert.strictEqual(
      nextSpot(spots(GO_FILE, align(GO_FILE, GO_FILE)), 0),
      undefined
    );
    assert.strictEqual(ghost(GO_FILE, GO_FILE, 0), undefined);
  });

  test('지울 파일: 정답이 빈 문자열이면 전부 빨강', () => {
    assert.deepStrictEqual(red('todo\n', ''), ['todo\n']);
    assert.strictEqual(ghost('todo\n', '', 0), undefined);
  });

  test('줄 하나를 지우고 다음 줄을 조금 고쳤다: 지운 줄만 빨강, 고친 줄은 고친 곳만', () => {
    const base = 'a\nold_line_to_delete()\nvalue = compute(x)\nb\n';
    const target = 'a\nvalue = compute(x, y)\nb\n';
    assert.deepStrictEqual(red(base, target), ['old_line_to_delete()\n']);
    assert.deepStrictEqual(inserted(base, target), [', y']);
  });

  test('고친 줄 앞에 줄을 넣었다: 넣은 줄은 통째로, 고친 줄은 고친 곳만', () => {
    const base = "import { a } from 'a'\n";
    const target = "import { z } from 'z'\nimport { a, c } from 'a'\n";
    assert.deepStrictEqual(red(base, target), []);
    assert.deepStrictEqual(inserted(base, target), [
      "import { z } from 'z'\n",
      ', c',
    ]);
  });

  test('지운 줄과 넣은 줄의 수가 같으면 유사도와 상관없이 순서대로 짝짓는다', () => {
    const base = 'x\nfoo(1)\nbar(1)\ny\n';
    const target = 'x\nbar(2)\nfoo(2)\ny\n';
    assert.deepStrictEqual(red(base, target), ['foo', '1', 'bar', '1']);
    assert.deepStrictEqual(inserted(base, target), ['bar', '2', 'foo', '2']);
  });

  test('줄 유사도에는 줄바꿈도 센다: 줄바꿈만 같은 줄도 짝이 되어 줄 전체가 빨강이 되지 않는다', () => {
    assert.deepStrictEqual(red('a\nba\n', 'b\nb\nb\n'), ['a', 'a']);
  });

  test('유사도가 같은 짝이 여럿이면 앞 줄과 짝짓는다', () => {
    assert.deepStrictEqual(red('a = 1\n', 'a = 2\na = 3\n'), ['1']);
    assert.deepStrictEqual(inserted('a = 1\n', 'a = 2\na = 3\n'), [
      '2',
      'a = 3\n',
    ]);
  });

  test('줄 두 개를 넣을 자리에서 Enter 를 친 직후: 빈 줄은 빨강이 아니고 회색 글자가 이어진다', () => {
    const doc = 'A\n\nB\n';
    const target = 'A\nN1\nN2\nB\n';
    assert.deepStrictEqual(red(doc, target, 2), []);
    assert.strictEqual(ghost(doc, target, 2), 'N1\nN2');
  });

  test('여러 줄 호출을 치기 시작해 자동으로 닫힌 ) 는 빨강이 아니다', () => {
    const doc = 'func f() {\n\tawait run()';
    const target =
      "func f() {\n\tawait run(root, {\n\t\tinput: files.join(''),\n\t});\n}";
    assert.deepStrictEqual(red(doc, target, doc.length - 1), []);
    assert.strictEqual(ghost(doc, target, doc.length - 1, 0), 'root, {');
  });

  test('화면만 보고 따라 치면 여러 모양의 편집이 모두 완료된다', () => {
    const cases: Array<[string, string, string]> = [
      ['새 파일', '', GO_FILE],
      [
        '줄 삭제 + 다음 줄 수정',
        'a\nold_line_to_delete()\nvalue = compute(x)\nb\n',
        'a\nvalue = compute(x, y)\nb\n',
      ],
      [
        '고친 줄 앞에 줄 추가',
        "import { a } from 'a'\n",
        "import { z } from 'z'\nimport { a, c } from 'a'\n",
      ],
      [
        '파일 맨 앞에 줄 추가',
        'package main\n\nfunc main() {}\n',
        '// Command demo does nothing.\npackage main\n\nfunc main() {}\n',
      ],
      ['줄 사이에 줄 추가', 'A\nB\n', 'A\nNEW\nB\n'],
      [
        '다른 코드로 바꾼 줄',
        'x\n\tresult := a + b\ny\n',
        'x\n\ttotal := sum(xs)\ny\n',
      ],
    ];
    for (const [name, start, target] of cases) {
      const result = follow(
        start,
        target,
        (start.length + target.length) * 3 + 20
      );
      assert.ok(result.done, `${name}: 완료되지 않음`);
    }
  });

  test('이모지를 바꿔도 서로게이트 쌍을 반으로 가르지 않는다', () => {
    assert.deepStrictEqual(red('x\u{1F600}y\n', 'x\u{1F603}y\n'), [
      '\u{1F600}',
    ]);
    assert.deepStrictEqual(inserted('x\u{1F600}y\n', 'x\u{1F603}y\n'), [
      '\u{1F603}',
    ]);
    assert.deepStrictEqual(red('- \u{1F300}\n', '- \u{1F700}\n'), [
      '\u{1F300}',
    ]);
  });

  test('미리 보여 줄 줄 수가 음수나 숫자가 아니면 0줄로 본다', () => {
    assert.strictEqual(ghost('', 'abc\ndef\n', 0, -1), 'abc');
    assert.strictEqual(ghost('', 'abc\ndef\n', 0, Number.NaN), 'abc');
  });

  test('정답 위치: 넣을 줄 자리는 그 줄의 시작, 같은 글자는 같은 자리다', () => {
    const target = 'a\nb\nc\nd\n';
    const doc = 'a\nd\n';
    const ops = align(doc, target);
    assert.strictEqual(
      positionAt(target, targetOffsetAt(ops, 2)).line,
      1,
      '넣을 b 의 줄'
    );
    assert.strictEqual(
      positionAt(target, targetOffsetAt(ops, 3)).line,
      3,
      'd 뒤 자리는 정답의 d 줄'
    );
    assert.strictEqual(targetOffsetAt(ops, 0), 0);
  });

  test('정답 위치: 지울 글자 안의 위치는 지울 자리로 본다', () => {
    const ops = align('x = 99\n', 'x = 1\n');
    assert.strictEqual(targetOffsetAt(ops, 5), 4);
  });
});
