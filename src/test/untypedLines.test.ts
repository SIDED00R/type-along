import * as assert from 'node:assert';
import {align, Op} from '../aligner';
import {linesOf, untypedRanges} from '../untypedLines';

function untypedLines(doc: string, target: string): number[] {
  return linesOf(target, untypedRanges(doc, align(doc, target)));
}

const TODO_BASE = [
  '"""사용법:',
  '    python todo.py add',
  '"""',
  '',
  'def add():',
  '    pass',
  '',
  '',
  'def main():',
  '    if command == "add":',
  '        add()',
  '',
].join('\n');

const TODO_LLM = [
  '"""사용법:',
  '    python todo.py add',
  '    python todo.py clear',
  '"""',
  '',
  'def add():',
  '    pass',
  '',
  '',
  'def clear():',
  '    save([])',
  '',
  '',
  'def main():',
  '    if command == "add":',
  '        add()',
  '    elif command == "clear":',
  '        clear()',
  '',
].join('\n');

suite('untypedLines', () => {
  test('파일 중간 세 곳에 줄을 넣으면 넣은 줄만 걸친다', () => {
    assert.deepStrictEqual(
      untypedLines(TODO_BASE, TODO_LLM),
      [2, 9, 10, 11, 12, 16, 17]
    );
  });

  test('줄 안에서 틀린 글자는 그 줄이고, 남는 줄을 통째로 지울 곳은 걸치지 않는다', () => {
    const target = 'a = 1\nb = 2\n';
    assert.deepStrictEqual(untypedLines('a = 1x\nb = 2\n', target), [0]);
    assert.deepStrictEqual(untypedLines('a = 1\nextra\nb = 2\n', target), []);
    assert.deepStrictEqual(
      untypedLines('a = 1\nb = 3\n', target),
      [1],
      '지우고 넣는 곳은 넣을 글자 범위'
    );
  });

  test('정답과 같으면 걸친 줄이 없다', () => {
    assert.deepStrictEqual(untypedLines(TODO_LLM, TODO_LLM), []);
  });

  test('optional 이 참인 조각은 빼고, 붙은 delete 와 insert 는 둘 다 참일 때만 뺀다', () => {
    const doc = 'a = 0\n';
    const ops = align(doc, 'a = 1\n');
    const all = () => true;
    const onlyDeletes = (op: Op) => op.kind === 'delete';
    assert.deepStrictEqual(untypedRanges(doc, ops, all), []);
    assert.deepStrictEqual(untypedRanges(doc, ops, onlyDeletes), [[4, 5]]);
  });

  test('줄 번호: 길이 0 범위는 그 자리의 줄, 줄 가운데의 줄바꿈으로 시작하는 범위는 그 줄을 세지 않는다', () => {
    const text = 'ab\ncd\nef\n';
    assert.deepStrictEqual(linesOf(text, [[3, 3]]), [1]);
    assert.deepStrictEqual(
      linesOf(text, [[2, 3]]),
      [0],
      '줄바꿈 하나뿐이면 그 줄바꿈의 줄'
    );
    assert.deepStrictEqual(linesOf(text, [[2, 5]]), [1]);
    assert.deepStrictEqual(
      linesOf(text, [[3, 9]]),
      [1, 2],
      '줄 끝 줄바꿈까지 든 범위는 다음 줄을 세지 않는다'
    );
    assert.deepStrictEqual(
      linesOf(text, [[9, 9]]),
      [3],
      '파일 끝은 끝 줄바꿈 뒤 빈 줄'
    );
    assert.deepStrictEqual(
      linesOf(text, [
        [6, 9],
        [0, 1],
      ]),
      [0, 2],
      '오름차순'
    );
  });

  test('줄 번호: 줄 시작의 빈 줄로 시작하는 범위는 그 빈 줄도 센다', () => {
    assert.deepStrictEqual(linesOf('a\n\n\nb\n', [[2, 4]]), [1, 2]);
    assert.deepStrictEqual(
      linesOf('\n\nx\n', [[0, 2]]),
      [0, 1],
      '파일 첫 줄의 빈 줄'
    );
    assert.deepStrictEqual(untypedLines('a\n', 'a\n\n\nb\n'), [1, 2, 3]);
  });
});
