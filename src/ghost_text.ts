import {Operation} from './aligner';

/** 커서 자리의 회색 글자. 문서의 [커서, replaceEnd) 를 text 로 바꾸는 모양이고, 그 범위의 글자는 text 의 앞부분과 같다. */
interface Ghost {
  text: string;
  replaceEnd: number;
}

const WORD_CHARACTER = /[\p{L}\p{N}_$]/u;
const LEADING_WORD = /^[\p{L}\p{N}_$]*/u;

/**
 * 커서 자리에 보여 줄 회색 글자.
 * 커서가 insert 조각을 넣을 수 있는 자리에 있으면 그 조각을 돌려준다. 넣을 수 있는 자리는 insert 의 at,
 * 바로 앞 delete 의 시작, 그리고 같은 글자가 이어져 insert 를 밀어도 결과가 같은 자리다.
 * 커서 뒤 같은 줄에 맞는 글자가 있고 바로 다음이 insert 면, 그 글자까지 덮어 이어지는 조각을 돌려준다.
 * 회색 글자는 커서 줄의 나머지와 그 뒤 requestedLines 줄까지다. 음수나 숫자가 아닌 값은 0줄로 본다.
 */
export function findGhost(
  documentText: string,
  operations: Operation[],
  cursor: number,
  requestedLines: number
): Ghost | undefined {
  const extraLines = requestedLines > 0 ? requestedLines : 0;
  for (let index = 0; index < operations.length; index++) {
    const found = findInsertionText(documentText, operations, index, cursor);
    if (found !== undefined) {
      const text = found.anchored
        ? found.text +
          buildContinuation(documentText, operations, index, extraLines)
        : found.text;
      return {text: clipLines(text, extraLines), replaceEnd: cursor};
    }
  }
  const containing = operations.findIndex(
    operation =>
      operation.kind === 'equal' &&
      operation.start <= cursor &&
      cursor < operation.end
  );
  const next = operations[containing + 1];
  if (containing !== -1 && next?.kind === 'insert') {
    const between = documentText.slice(cursor, next.at);
    if (!between.includes('\n')) {
      const text =
        between +
        next.text +
        buildContinuation(documentText, operations, containing + 1, extraLines);
      return {text: clipLines(text, extraLines), replaceEnd: next.at};
    }
  }
  return undefined;
}

/**
 * 커서 자리에서 쳐야 할 정답 단어. 회색 글자에 새로 칠 단어 글자가 있고, 커서 앞에 친 단어 조각에 빨강이 없을 때만 돌려준다.
 * start 는 커서 앞 단어 조각이 시작하는 문서 위치, end 는 커서 뒤에 이미 있는 그 단어 글자의 끝이고,
 * word 는 커서 앞 조각과 회색 글자 앞쪽 단어 글자를 이은 것이다.
 */
export function findNextWord(
  documentText: string,
  operations: Operation[],
  cursor: number
): {start: number; end: number; word: string} | undefined {
  const ghost = findGhost(documentText, operations, cursor, 0);
  if (!ghost) {
    return undefined;
  }
  const rest = LEADING_WORD.exec(ghost.text)![0];
  const existing = LEADING_WORD.exec(
    documentText.slice(cursor, ghost.replaceEnd)
  )![0];
  if (rest.length <= existing.length) {
    return undefined;
  }
  let start = cursor;
  while (start > 0 && WORD_CHARACTER.test(documentText[start - 1])) {
    start--;
  }
  if (
    operations.some(
      operation =>
        operation.kind === 'delete' &&
        operation.start < cursor &&
        operation.end > start
    )
  ) {
    return undefined;
  }
  return {
    start,
    end: cursor + existing.length,
    word: documentText.slice(start, cursor) + rest,
  };
}

/** anchored 는 insert 를 제자리(at 또는 바로 앞 delete 의 시작)에서 쓴다는 뜻이다. */
function findInsertionText(
  documentText: string,
  operations: Operation[],
  index: number,
  cursor: number
): {text: string; anchored: boolean} | undefined {
  const operation = operations[index];
  if (operation.kind !== 'insert') {
    return undefined;
  }
  const previous = operations[index - 1];
  const next = operations[index + 1];
  if (
    operation.at === cursor ||
    (previous?.kind === 'delete' &&
      previous.end === operation.at &&
      previous.start === cursor)
  ) {
    return {text: operation.text, anchored: true};
  }
  let text: string | undefined;
  if (
    previous?.kind === 'equal' &&
    cursor >= previous.start &&
    cursor < operation.at
  ) {
    text = slideLeft(documentText, operation.text, operation.at, cursor);
  } else if (
    next?.kind === 'equal' &&
    cursor > operation.at &&
    cursor <= next.end
  ) {
    text = slideRight(documentText, operation.text, operation.at, cursor);
  }
  return text === undefined ? undefined : {text, anchored: false};
}

/**
 * index 의 insert 뒤로 이어지는 insert 들을 같음 조각 너머 앞으로 밀어 붙인 글자.
 * insert, 같음, insert 가 이어지고 뒤 insert 를 같음 조각의 시작까지 밀 수 있을 때만 붙인다.
 */
function buildContinuation(
  documentText: string,
  operations: Operation[],
  index: number,
  extraLines: number
): string {
  let text = '';
  for (let current = index; ; current += 2) {
    const equal = operations[current + 1];
    const insert = operations[current + 2];
    if (
      equal?.kind !== 'equal' ||
      insert?.kind !== 'insert' ||
      text.split('\n').length > extraLines + 1
    ) {
      return text;
    }
    const slid = slideLeft(documentText, insert.text, insert.at, equal.start);
    if (slid === undefined) {
      return text;
    }
    text += slid;
  }
}

function slideLeft(
  documentText: string,
  text: string,
  from: number,
  to: number
): string | undefined {
  let rotated = text;
  for (let position = from; position > to; position--) {
    const last = rotated[rotated.length - 1];
    if (documentText[position - 1] !== last) {
      return undefined;
    }
    rotated = last + rotated.slice(0, -1);
  }
  return rotated;
}

function slideRight(
  documentText: string,
  text: string,
  from: number,
  to: number
): string | undefined {
  let rotated = text;
  for (let position = from; position < to; position++) {
    if (documentText[position] !== rotated[0]) {
      return undefined;
    }
    rotated = rotated.slice(1) + rotated[0];
  }
  return rotated;
}

function clipLines(text: string, extraLines: number): string {
  let newline = -1;
  for (let count = 0; count <= extraLines; count++) {
    newline = text.indexOf('\n', newline + 1);
    if (newline === -1) {
      return text;
    }
  }
  return text.slice(0, newline);
}
