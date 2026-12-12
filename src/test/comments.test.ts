import * as assert from 'node:assert';
import {align} from '../aligner';
import {commentRanges} from '../comments';
import {Practice, practiceOf} from '../practice';
import {linesOf} from '../untypedLines';

function comments(text: string, file: string): string[] {
  return commentRanges(text, file).map(([start, end]) =>
    text.slice(start, end)
  );
}

function practice(doc: string, target: string, file: string): Practice {
  return practiceOf({
    doc,
    target,
    ops: align(doc, target),
    docComments: commentRanges(doc, file),
    targetComments: commentRanges(target, file),
  });
}

/** 빨강으로 칠할 글자들. */
function red(doc: string, target: string, file: string): string[] {
  return practice(doc, target, file).red.map(([start, end]) =>
    doc.slice(start, end)
  );
}

suite('comments', () => {
  test('Python: # 주석과 줄에 혼자 있는 세 따옴표 문자열은 주석이고, 문자열 안 # 과 대입한 세 따옴표 문자열은 아니다', () => {
    const text = [
      '"""모듈 설명"""',
      'x = "# 아님"  # 주석',
      'y = """여러 줄',
      '# 문자열 안"""',
      'def f():',
      "    r'''함수 설명",
      "    둘째 줄'''",
      '',
    ].join('\n');
    assert.deepStrictEqual(comments(text, 'a.py'), [
      '"""모듈 설명"""',
      '# 주석',
      "r'''함수 설명\n    둘째 줄'''",
    ]);
  });

  test('C 계열: // 와 /* */ 는 주석이고 문자열 안의 // 는 아니다. 닫히지 않은 블록 주석은 주석이 아니다', () => {
    const text =
      'const url = "http://a"; // 주소\n/* 블록\n주석 */ let b = `x // y`;\n/* 안 닫힘';
    assert.deepStrictEqual(comments(text, 'a.ts'), [
      '// 주소',
      '/* 블록\n주석 */',
    ]);
  });

  test('JS·TS 정규식 안의 /* 와 // 는 주석이 아니고, JSX 와 템플릿 문자열 뒤의 // 주석은 주석이다', () => {
    const trim =
      "const trim = (url) => url.replace(/\\/*$/, '');\nexport const a = 1; // 끝\n";
    assert.deepStrictEqual(comments(trim, 'a.ts'), ['// 끝']);
    assert.deepStrictEqual(
      comments('const ok = /^https?:\\/\\//.test(u) && a;\n', 'a.ts'),
      []
    );
    const jsx =
      '<p><b>Hi</b> <a href={`/u/${id}`}>x</a></p>;\nconst url = `https://${host}/api`; fetch(url); // 호출\n';
    assert.deepStrictEqual(comments(jsx, 'a.tsx'), ['// 호출']);
    assert.deepStrictEqual(
      comments('const half = a / b / c; // 나눗셈\n', 'a.js'),
      ['// 나눗셈']
    );
    assert.deepStrictEqual(
      comments('const half = a / b; // 나눗셈\n', 'a.js'),
      ['// 나눗셈'],
      '식별자 뒤 / 는 나눗셈'
    );
    const returned = 'function f(u) { return /^\\/\\//.test(u); } // c\n';
    assert.deepStrictEqual(
      comments(returned, 'a.js'),
      ['// c'],
      'return 뒤는 정규식'
    );
    assert.deepStrictEqual(
      comments('const r = /[/"]/; // c\n', 'a.ts'),
      ['// c'],
      '문자 클래스 안 / 는 정규식 끝이 아님'
    );
    assert.deepStrictEqual(
      comments('@v: `1 // 2`;\n', 'a.less'),
      [],
      'LESS 의 백틱 문자열'
    );
  });

  test('Lua 의 닫히지 않은 --[[ 는 줄 주석으로도 보지 않는다', () => {
    assert.deepStrictEqual(comments('--[[ 설명\nx = 1\n', 'a.lua'), []);
    assert.deepStrictEqual(comments('--[[ 설명 ]] x = 1 -- 끝\n', 'a.lua'), [
      '--[[ 설명 ]]',
      '-- 끝',
    ]);
  });

  test('SQL 은 --, 이름으로 고르는 Dockerfile 은 줄 첫 #, 모르는 확장자는 주석이 없다', () => {
    assert.deepStrictEqual(comments('select 1; -- 하나\n', 'q.sql'), [
      '-- 하나',
    ]);
    assert.deepStrictEqual(
      comments('# 기반 이미지\nFROM node # 아님\nRUN echo a#b\n', 'Dockerfile'),
      ['# 기반 이미지']
    );
    assert.deepStrictEqual(comments('# 제목\n', 'notes.md'), []);
  });

  test('# 계열은 줄 시작이나 공백·; 뒤의 # 만 주석이다', () => {
    const shell =
      'echo "#x" # 출력\n# 줄 주석\nif [ $# -ne 0 ]; then n=${#arr[@]};# 끝\n';
    assert.deepStrictEqual(comments(shell, 'run.sh'), [
      '# 출력',
      '# 줄 주석',
      '# 끝',
    ]);
    assert.deepStrictEqual(comments('url: http://a/#x  # 설명\n', 'a.yml'), [
      '# 설명',
    ]);
    assert.deepStrictEqual(comments('n = $#arr + 1;\n', 'a.pl'), []);
  });

  test('Python 괄호 안의 세 따옴표 문자열은 독스트링이 아니다', () => {
    assert.deepStrictEqual(
      comments(
        'cursor.execute(\n    """\n    SELECT nmae FROM users\n    """\n)\n',
        'db.py'
      ),
      []
    );
    const returned =
      'def f():\n    """설명"""\n    return (\n        """abc"""\n    )\n';
    assert.deepStrictEqual(comments(returned, 'a.py'), ['"""설명"""']);
  });

  test('Kotlin·Java 의 세 따옴표 문자열 안 // 는 주석이 아니고, Kotlin 원시 문자열의 역슬래시는 이스케이프가 아니다', () => {
    assert.deepStrictEqual(
      comments('val s = """\n  http://a\n""" // 끝\n', 'a.kt'),
      ['// 끝']
    );
    assert.deepStrictEqual(
      comments(
        'val p = """C:\\dir\\"""\nval u = """http://x"""; go(2)\n',
        'a.kt'
      ),
      []
    );
    assert.deepStrictEqual(
      comments('String s = """\n  http://a\n  """;\n', 'A.java'),
      []
    );
    assert.deepStrictEqual(
      comments('val s =\n    """\n    // x\n    """\n', 'a.kt'),
      [],
      'Kotlin 에는 독스트링이 없다'
    );
  });

  test('SCSS 의 따옴표 없는 url( ) 안 // 는 주석이 아니다', () => {
    assert.deepStrictEqual(
      comments(
        'a { background: url(http://x/a.png); color: red; } // 끝\n',
        'a.scss'
      ),
      ['// 끝']
    );
    assert.deepStrictEqual(
      comments('a { background: URL(http://x/a.png); }\n', 'a.less'),
      []
    );
  });

  test('주석 안에서 틀린 글자는 빨강이 아니고 코드에서 틀린 글자는 빨강이다', () => {
    const target = 'x = 1  # 하나\nz = 0\n';
    assert.deepStrictEqual(red('x = 1  # 둘둘\nz = 1\n', target, 'a.py'), [
      '1',
    ]);
    assert.deepStrictEqual(red('x = 2  # 하나\nz = 0\n', target, 'a.py'), [
      '2',
    ]);
  });

  test('주석 줄을 건너뛰면 그 자리는 칠 곳이 아니고 코드가 같으면 완료다', () => {
    const result = practice(
      'x = 1\ny = 2\n',
      '# 설명\nx = 1\n"""독스트링"""\ny = 2\n',
      'a.py'
    );
    assert.deepStrictEqual(result, {
      done: true,
      spots: [],
      red: [],
      pending: [],
    });
  });

  test('주석을 다르게 쳐도 완료이고, 코드가 다르면 주석이 같아도 완료가 아니다', () => {
    const target = 'x = 1  # 하나\n';
    assert.strictEqual(
      practice('x = 1  # 다른 말\n', target, 'a.py').done,
      true
    );
    assert.strictEqual(practice('x = 2  # 하나\n', target, 'a.py').done, false);
  });

  test('코드 줄을 빠뜨리면 주석 옆이어도 칠 곳으로 남는다', () => {
    const result = practice(
      '# 설명\ny = 2\n',
      '# 설명\nx = 1\ny = 2\n',
      'a.py'
    );
    assert.strictEqual(result.done, false);
    assert.strictEqual(result.spots.length, 1);
  });

  test('주석과 겹치지 않는 공백만의 차이(들여쓰기)는 칠 곳으로 남는다', () => {
    assert.strictEqual(
      practice('if x:\n  y = 1\n', 'if x:\n    y = 1\n', 'a.py').spots.length,
      1
    );
  });

  test('줄 끝 주석을 다르게 쳤으면 그 자리는 칠 곳이 아니고 다른 코드 한 곳만 남는다', () => {
    const result = practice(
      'x = 1  # 둘\nz = 0\n',
      'x = 1  # 하나\nz = 9\n',
      'a.py'
    );
    assert.strictEqual(result.spots.length, 1);
    assert.deepStrictEqual(
      red('x = 1  # 둘\nz = 0\n', 'x = 1  # 하나\nz = 9\n', 'a.py'),
      ['0']
    );
    assert.strictEqual(
      practice('# 하\nx = 0\n', '# 하나\nx = 1\n', 'a.py').spots.length,
      1
    );
    assert.strictEqual(
      practice('// 호\nlet x = 0;\n', '// 호출\nlet x = 1;\n', 'a.ts').spots
        .length,
      1
    );
  });

  test('LLM 이 지우거나 더한 주석 줄은 통째로 칠 곳이 아니고 빨강도 아니어서 다른 코드 한 곳만 남는다', () => {
    const removed = practice('# 낡은 설명\nx = 0\n', 'x = 1\n', 'a.py');
    assert.strictEqual(removed.spots.length, 1);
    assert.deepStrictEqual(red('# 낡은 설명\nx = 0\n', 'x = 1\n', 'a.py'), [
      '0',
    ]);
    assert.strictEqual(
      practice('x = 0\n', '# 설명\nx = 1\n', 'a.py').spots.length,
      1
    );
  });

  test('다른 코드 차이가 함께 있어도 주석 표시만 지우거나 넣는 편집은 칠 곳으로 남는다', () => {
    assert.strictEqual(
      practice('a = 0\n# x = 1\nb = 2\n', 'a = 9\nx = 1\nb = 2\n', 'a.py').spots
        .length,
      2
    );
    assert.strictEqual(
      practice('a = 0\nx = 1\nb = 2\n', 'a = 9\n# x = 1\nb = 2\n', 'a.py').spots
        .length,
      2
    );
  });

  test('LLM 이 지운 줄 끝 주석은 앞 공백까지 빨강도 칠 곳도 아니다', () => {
    assert.deepStrictEqual(
      red('x = 1  # note\nz = 0\n', 'x = 1\nz = 9\n', 'a.py'),
      ['0']
    );
    assert.strictEqual(
      practice('x = 1  # note\nz = 0\n', 'x = 1\nz = 9\n', 'a.py').spots.length,
      1
    );
  });

  test('주석 표시만 지우거나 넣는 편집은 칠 곳이고, 지울 주석 표시는 빨강이다', () => {
    const uncomment = practice(
      'a = 0\n# x = 1\nb = 2\n',
      'a = 0\nx = 1\nb = 2\n',
      'a.py'
    );
    assert.strictEqual(uncomment.done, false);
    assert.strictEqual(uncomment.spots.length, 1);
    assert.deepStrictEqual(
      red('a = 0\n# x = 1\nb = 2\n', 'a = 0\nx = 1\nb = 2\n', 'a.py'),
      ['# ']
    );
    assert.strictEqual(
      practice('a = 0\nx = 1\nb = 2\n', 'a = 0\n# x = 1\nb = 2\n', 'a.py').spots
        .length,
      1
    );
    assert.deepStrictEqual(red('// callApi();\n', 'callApi();\n', 'a.ts'), [
      '// ',
    ]);
    assert.strictEqual(
      practice('# c\nx = 1\n', '# c\n# x = 1\n', 'a.py').spots.length,
      1
    );
  });

  test('주석 줄과 함께 넣을 코드 줄의 들여쓰기는 칠 곳이다', () => {
    const result = practice(
      'if x:\ny = 1\n',
      'if x:\n    # note\n    y = 1\n',
      'a.py'
    );
    assert.strictEqual(result.done, false);
    assert.ok(result.spots.length > 0);
  });

  test('주석 줄의 들여쓰기만 다르면 칠 곳도 빨강도 아니고, LLM 이 지운 줄 끝 주석 앞 공백도 빨강이 아니다', () => {
    const doc = 'def f():\n      # c\n    x = 1\ny = 0\n';
    const target = 'def f():\n    # c\n    x = 1\ny = 9\n';
    assert.strictEqual(practice(doc, target, 'a.py').spots.length, 1);
    assert.deepStrictEqual(red(doc, target, 'a.py'), ['0']);
    const done = {done: true, spots: [], red: [], pending: []};
    assert.deepStrictEqual(
      practice('x = 1  # note\n', 'x = 1\n', 'a.py'),
      done
    );
  });

  test('주석을 빼고 칠 곳이 없는데 완료가 아니면 주석 자리도 칠 곳과 빨강으로 센다', () => {
    const blankForComment = practice(
      'x = 1\n\ny = 2\n',
      'x = 1\n# note\ny = 2\n',
      'a.py'
    );
    assert.strictEqual(blankForComment.done, false);
    assert.ok(blankForComment.spots.length > 0);
    assert.deepStrictEqual(
      red('x = 1\n# note\ny = 2\n', 'x = 1\n\ny = 2\n', 'a.py'),
      ['# note']
    );
  });

  test('남은 정답 범위도 주석만 다른 조각은 빼고, 주석밖에 안 남았는데 완료가 아니면 주석 자리도 넣는다', () => {
    const target = '# 설명\nx = 1\n';
    assert.deepStrictEqual(
      linesOf(target, practice('x = 0\n', target, 'a.py').pending),
      [1]
    );
    const blankTarget = 'x = 1\n# note\ny = 2\n';
    assert.deepStrictEqual(
      linesOf(
        blankTarget,
        practice('x = 1\n\ny = 2\n', blankTarget, 'a.py').pending
      ),
      [1]
    );
  });

  test('빈 줄과 문자열 안은 주석이 있는 파일에서도 글자 그대로 비교하고, 독스트링 안 빈 줄은 독스트링과 함께 빠진다', () => {
    assert.strictEqual(
      practice('# c\nx = 1\ny = 2\n', '# c\nx = 1\n\ny = 2\n', 'a.py').done,
      false
    );
    assert.strictEqual(
      practice(
        '# c\nT = """\na\nb\n"""\n',
        '# c\nT = """\na\n\nb\n"""\n',
        'a.py'
      ).done,
      false
    );
    const docstring =
      'def f():\n    """설명.\n\n    둘째.\n    """\n    return 1\n';
    assert.strictEqual(
      practice('def f():\n    return 1\n', docstring, 'a.py').done,
      true
    );
  });
});
