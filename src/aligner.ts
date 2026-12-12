import {Change, diffChars, diffLines} from 'diff';

/**
 * 문서 좌표로 표현한 diff 조각.
 * equal 과 delete 는 문서의 [start, end) 범위이고, insert 는 문서의 at 위치에 정답 text 가 빠져 있다는 뜻이다.
 * 같은 자리의 delete 와 insert 는 항상 delete 가 먼저 오고, insert 의 at 은 delete 의 end 와 같다.
 */
export type Operation =
  | {kind: 'equal'; start: number; end: number}
  | {kind: 'delete'; start: number; end: number}
  | {kind: 'insert'; at: number; text: string};

export interface Position {
  line: number;
  character: number;
}

/** 커서 자리의 회색 글자. 문서의 [커서, replaceEnd) 를 text 로 바꾸는 모양이고, 그 범위의 글자는 text 의 앞부분과 같다. */
export interface Ghost {
  text: string;
  replaceEnd: number;
}

/** 줄 안 글자 diff 의 편집 수 상한. 넘으면 줄 가운데를 통째로 지우고 넣는 것으로 본다. */
const MAX_CHARACTER_EDITS = 400;

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * 정답의 파일 끝 줄바꿈을 문서에 맞춘다. 파일 끝 줄바꿈 하나는 차이로 보지 않는다.
 * 자동으로 닫힌 } 뒤처럼 회색 글자로 보이지 않는 파일 끝 줄바꿈 때문에 완료가 안 되는 일을 없앤다.
 * 빈 정답(지울 파일)은 그대로 둔다.
 */
export function matchFinalNewline(
  target: string,
  documentText: string
): string {
  if (target === '') {
    return target;
  }
  const body = target.endsWith('\n') ? target.slice(0, -1) : target;
  return documentText.endsWith('\n') ? `${body}\n` : body;
}

/**
 * 문서와 정답의 diff 를 문서 좌표로 만든다.
 * 줄 단위 diff 로 바뀐 덩어리를 찾고, 덩어리 안에서는 줄끼리 짝지어 글자 diff 를 한다.
 * 지운 줄과 넣은 줄의 수가 같으면 순서대로, 다르면 유사도로 짝짓는다(pairBySimilarity).
 * cursor 를 주면 커서 줄에서 커서 뒤에 있는 같은 글자(자동으로 닫힌 괄호 같은)를 빨강으로 합치지 않는다.
 * 커서 뒤가 자동으로 닫힌 글자뿐이면 커서 자리에서 줄을 나눠 본 diff 도 계산해 빨강이 적은 쪽을 쓴다.
 * { 를 쳐서 닫힌 } 가 아래쪽 줄의 } 와 맞춰지는 경우다.
 */
export function align(
  documentText: string,
  target: string,
  cursor?: number
): Operation[] {
  const operations = alignLines(documentText, target, cursor);
  const split =
    cursor === undefined ? undefined : splitBeforeClosers(documentText, cursor);
  if (!split || cursor === undefined) {
    return operations;
  }
  const alternative = alignSplit(split, target, cursor);
  return countDeletedCharacters(alternative) <
    countDeletedCharacters(operations)
    ? alternative
    : operations;
}

interface SplitDocument {
  text: string;
  /** 나눈 텍스트에서 끼워 넣은 줄바꿈의 위치. */
  virtual: number;
}

function splitBeforeClosers(
  documentText: string,
  cursor: number
): SplitDocument | undefined {
  const lineEnd = documentText.indexOf('\n', cursor);
  const tail = documentText.slice(
    cursor,
    lineEnd === -1 ? documentText.length : lineEnd
  );
  if (!AUTO_CLOSED.test(tail)) {
    return undefined;
  }
  return {
    text: `${documentText.slice(0, cursor)}\n${documentText.slice(cursor)}`,
    virtual: cursor,
  };
}

/** 끼워 넣은 줄바꿈이 있는 텍스트로 diff 한 뒤 원래 문서 좌표로 되돌린다. 같음에 든 줄바꿈은 insert 가 된다. */
function alignSplit(
  split: SplitDocument,
  target: string,
  cursor: number
): Operation[] {
  const builder = new OperationBuilder();
  for (const operation of alignLines(split.text, target, cursor)) {
    if (operation.kind === 'insert') {
      builder.insert(operation.text);
      continue;
    }
    let position = operation.start;
    while (position < operation.end) {
      if (position === split.virtual) {
        if (operation.kind === 'equal') {
          builder.insert('\n');
        }
        position++;
        continue;
      }
      let stop = position;
      while (stop < operation.end && stop !== split.virtual) {
        stop++;
      }
      if (operation.kind === 'equal') {
        builder.keep(stop - position);
      } else {
        builder.delete(stop - position);
      }
      position = stop;
    }
  }
  return builder.operations;
}

function countDeletedCharacters(operations: Operation[]): number {
  return operations.reduce(
    (sum, operation) =>
      sum + (operation.kind === 'delete' ? operation.end - operation.start : 0),
    0
  );
}

function alignLines(
  documentText: string,
  target: string,
  cursor: number | undefined
): Operation[] {
  const builder = new OperationBuilder();
  const parts = diffLines(documentText, target);
  let index = 0;
  while (index < parts.length) {
    if (!parts[index].added && !parts[index].removed) {
      builder.keep(parts[index].value.length);
      index++;
      continue;
    }
    let removed = '';
    let added = '';
    while (
      index < parts.length &&
      (parts[index].added || parts[index].removed)
    ) {
      if (parts[index].removed) {
        removed += parts[index].value;
      } else {
        added += parts[index].value;
      }
      index++;
    }
    refineHunk(builder, removed, added, cursor);
  }
  return builder.operations;
}

function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function refineHunk(
  builder: OperationBuilder,
  removed: string,
  added: string,
  cursor: number | undefined
): void {
  const removedLines = splitLines(removed);
  const addedLines = splitLines(added);
  const pairs =
    removedLines.length === addedLines.length
      ? pairInOrder(0, 0, removedLines.length)
      : pairBySimilarity(removedLines, addedLines, builder.position, cursor);
  let removedIndex = 0;
  let addedIndex = 0;
  for (const [pairRemoved, pairAdded] of pairs) {
    for (; removedIndex < pairRemoved; removedIndex++) {
      builder.delete(removedLines[removedIndex].length);
    }
    builder.insert(addedLines.slice(addedIndex, pairAdded).join(''));
    refineLine(
      builder,
      removedLines[pairRemoved],
      addedLines[pairAdded],
      cursor
    );
    removedIndex = pairRemoved + 1;
    addedIndex = pairAdded + 1;
  }
  for (; removedIndex < removedLines.length; removedIndex++) {
    builder.delete(removedLines[removedIndex].length);
  }
  builder.insert(addedLines.slice(addedIndex).join(''));
}

/** 줄 짝짓기 표의 칸 수 상한. 넘으면 순서대로 짝짓는다. */
const MAX_PAIRING_CELLS = 250_000;

function pairInOrder(
  removedStart: number,
  addedStart: number,
  count: number
): Array<[number, number]> {
  return Array.from(
    {length: count},
    (_, offset) =>
      [removedStart + offset, addedStart + offset] as [number, number]
  );
}

/**
 * 줄 수가 다른 덩어리에서 지운 줄과 넣은 줄의 짝. 유사도 합이 가장 큰 짝들을 고르고(같으면 앞 줄 먼저),
 * 고른 짝 사이에 남은 줄은 순서대로 짝짓는다.
 */
function pairBySimilarity(
  removedLines: string[],
  addedLines: string[],
  hunkStart: number,
  cursor: number | undefined
): Array<[number, number]> {
  const removedCount = removedLines.length;
  const addedCount = addedLines.length;
  if (removedCount === 0 || addedCount === 0) {
    return [];
  }
  if (removedCount * addedCount > MAX_PAIRING_CELLS) {
    return pairInOrder(0, 0, Math.min(removedCount, addedCount));
  }
  const similarity = buildSimilarity(
    removedLines,
    addedLines,
    hunkStart,
    cursor
  );
  const anchors = findAnchors(removedCount, addedCount, similarity);
  return pairAroundAnchors(anchors, removedCount, addedCount);
}

/** 커서가 든 지운 줄의 번호와 그 줄 안의 커서 위치. 커서가 지운 줄들 밖이면 line 은 -1 이다. */
function findCursorLine(
  removedLines: string[],
  hunkStart: number,
  cursor: number | undefined
): {line: number; column: number} {
  let line = -1;
  let column = 0;
  for (
    let index = 0, lineStart = hunkStart;
    index < removedLines.length;
    lineStart += removedLines[index].length, index++
  ) {
    const textLength =
      removedLines[index].length - (removedLines[index].endsWith('\n') ? 1 : 0);
    if (
      cursor !== undefined &&
      cursor >= lineStart &&
      cursor <= lineStart + textLength
    ) {
      line = index;
      column = cursor - lineStart;
    }
  }
  return {line, column};
}

/**
 * 지운 줄과 넣은 줄의 유사도를 세는 함수. 유사도는 줄바꿈을 포함한 공통 접두와 공통 접미의 길이다.
 * 커서가 있는 줄은 커서 앞에 친 내용이 있거나 커서 뒤가 비었거나 자동으로 닫힌 글자뿐일 때 measureCursorLineSimilarity 로 센다.
 */
function buildSimilarity(
  removedLines: string[],
  addedLines: string[],
  hunkStart: number,
  cursor: number | undefined
): (removedIndex: number, addedIndex: number) => number {
  const {line: cursorLine, column: cursorColumn} = findCursorLine(
    removedLines,
    hunkStart,
    cursor
  );
  const cursorTyped =
    cursorLine === -1 ? '' : removedLines[cursorLine].slice(0, cursorColumn);
  const cursorRest =
    cursorLine === -1
      ? ''
      : removedLines[cursorLine].slice(cursorColumn).replace(/\n$/, '');
  const scoreTyped =
    findLeadingWhitespace(cursorTyped).length < cursorTyped.length ||
    cursorRest === '' ||
    AUTO_CLOSED.test(cursorRest);
  return (removedIndex: number, addedIndex: number): number => {
    const removedLine = removedLines[removedIndex];
    const addedLine = addedLines[addedIndex];
    if (removedIndex === cursorLine && scoreTyped) {
      return measureCursorLineSimilarity(cursorTyped, addedLine);
    }
    const prefix = measureCommonPrefix(removedLine, addedLine);
    return (
      prefix +
      measureCommonSuffix(removedLine.slice(prefix), addedLine.slice(prefix))
    );
  };
}

/**
 * best[r][a] 는 r 번째 지운 줄과 a 번째 넣은 줄부터 끝까지에서 고를 수 있는 짝들의 유사도 합 최댓값이다.
 * scores 는 r * addedCount + a 칸에 두 줄의 유사도를 담는다.
 */
function fillBestTable(
  removedCount: number,
  addedCount: number,
  similarity: (removedIndex: number, addedIndex: number) => number
): {scores: Int32Array; best: Int32Array[]} {
  const scores = new Int32Array(removedCount * addedCount);
  const best = Array.from(
    {length: removedCount + 1},
    () => new Int32Array(addedCount + 1)
  );
  for (let removedIndex = removedCount - 1; removedIndex >= 0; removedIndex--) {
    for (let addedIndex = addedCount - 1; addedIndex >= 0; addedIndex--) {
      const score = similarity(removedIndex, addedIndex);
      scores[removedIndex * addedCount + addedIndex] = score;
      const paired =
        score > 0 ? score + best[removedIndex + 1][addedIndex + 1] : 0;
      const skipRemoved = best[removedIndex + 1][addedIndex];
      const skipAdded = best[removedIndex][addedIndex + 1];
      best[removedIndex][addedIndex] = Math.max(skipRemoved, skipAdded, paired);
    }
  }
  return {scores, best};
}

/** 유사도 합이 가장 큰 짝들. 합이 같으면 앞 줄을 먼저 짝짓는다. */
function findAnchors(
  removedCount: number,
  addedCount: number,
  similarity: (removedIndex: number, addedIndex: number) => number
): Array<[number, number]> {
  const {scores, best} = fillBestTable(removedCount, addedCount, similarity);
  const anchors: Array<[number, number]> = [];
  for (
    let removedIndex = 0, addedIndex = 0;
    removedIndex < removedCount && addedIndex < addedCount;
  ) {
    const score = scores[removedIndex * addedCount + addedIndex];
    if (
      score > 0 &&
      best[removedIndex][addedIndex] ===
        score + best[removedIndex + 1][addedIndex + 1]
    ) {
      anchors.push([removedIndex, addedIndex]);
      removedIndex++;
      addedIndex++;
    } else if (
      best[removedIndex][addedIndex] === best[removedIndex + 1][addedIndex]
    ) {
      removedIndex++;
    } else {
      addedIndex++;
    }
  }
  return anchors;
}

/** anchors 사이에 남은 줄을 순서대로 짝지어 anchors 와 함께 돌려준다. */
function pairAroundAnchors(
  anchors: Array<[number, number]>,
  removedCount: number,
  addedCount: number
): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  let removedStart = 0;
  let addedStart = 0;
  for (const [anchorRemoved, anchorAdded] of [
    ...anchors,
    [removedCount, addedCount] as [number, number],
  ]) {
    const gap = Math.min(
      anchorRemoved - removedStart,
      anchorAdded - addedStart
    );
    pairs.push(...pairInOrder(removedStart, addedStart, gap));
    if (anchorRemoved < removedCount) {
      pairs.push([anchorRemoved, anchorAdded]);
    }
    removedStart = anchorRemoved + 1;
    addedStart = anchorAdded + 1;
  }
  return pairs;
}

/**
 * 커서 줄에서 커서 앞에 친 부분과 넣은 줄의 유사도. 들여쓰기를 뗀 내용끼리의 공통 접두 길이이고,
 * 내용이 한 글자라도 맞으면 들여쓰기가 같을 때 그 길이를 더한다. 들여쓰기만 친 줄은 0이다.
 */
function measureCursorLineSimilarity(typed: string, addedLine: string): number {
  const typedIndent = findLeadingWhitespace(typed);
  const addedIndent = findLeadingWhitespace(addedLine);
  const content = measureCommonPrefix(
    typed.slice(typedIndent.length),
    addedLine.slice(addedIndent.length)
  );
  if (content === 0) {
    return 0;
  }
  return content + (typedIndent === addedIndent ? typedIndent.length : 0);
}

function findLeadingWhitespace(line: string): string {
  return /^[ \t]*/.exec(line)![0];
}

/** 짝지은 두 줄의 글자 diff. 들여쓰기가 다르면 들여쓰기와 내용을 따로 비교한다. */
function refineLine(
  builder: OperationBuilder,
  removedLine: string,
  addedLine: string,
  cursor: number | undefined
): void {
  let removed = removedLine;
  let added = addedLine;
  let trailingDelete = 0;
  let trailingInsert = '';
  if (removed.endsWith('\n') && !added.endsWith('\n')) {
    removed = removed.slice(0, -1);
    trailingDelete = 1;
  } else if (!removed.endsWith('\n') && added.endsWith('\n')) {
    added = added.slice(0, -1);
    trailingInsert = '\n';
  }
  const lineStart = builder.position;
  const protectFrom =
    cursor !== undefined &&
    cursor >= lineStart &&
    cursor <= lineStart + removed.length
      ? cursor
      : Number.POSITIVE_INFINITY;
  const removedIndent = findLeadingWhitespace(removed);
  const addedIndent = findLeadingWhitespace(added);
  if (removedIndent !== addedIndent) {
    const sharedIndent = measureCommonPrefix(removedIndent, addedIndent);
    builder.keep(sharedIndent);
    builder.delete(removedIndent.length - sharedIndent);
    builder.insert(addedIndent.slice(sharedIndent));
    removed = removed.slice(removedIndent.length);
    added = added.slice(addedIndent.length);
  }
  refineContent(builder, removed, added, protectFrom);
  builder.delete(trailingDelete);
  builder.insert(trailingInsert);
}

/** refineLine 이 줄 끝 줄바꿈과 들여쓰기를 처리하고 남은 두 내용의 글자 diff. */
function refineContent(
  builder: OperationBuilder,
  removed: string,
  added: string,
  protectFrom: number
): void {
  const contentStart = builder.position;
  const prefix = measureCommonPrefix(removed, added);
  const suffix = measureCommonSuffix(
    removed.slice(prefix),
    added.slice(prefix)
  );
  const removedMiddle = removed.slice(prefix, removed.length - suffix);
  const addedMiddle = added.slice(prefix, added.length - suffix);
  builder.keep(prefix);
  const changes =
    removedMiddle && addedMiddle
      ? diffChars(removedMiddle, addedMiddle, {
          maxEditLength: MAX_CHARACTER_EDITS,
        })
      : undefined;
  if (changes) {
    for (const segment of mergeTrivialEqualities(
      groupIntoSegments(changes),
      contentStart + prefix,
      protectFrom
    )) {
      if (segment.kind === 'equal') {
        builder.keep(segment.text.length);
      } else {
        builder.delete(segment.removed.length);
        builder.insert(segment.added);
      }
    }
  } else {
    builder.delete(removedMiddle.length);
    builder.insert(addedMiddle);
  }
  builder.keep(suffix);
}

type Segment =
  | {kind: 'equal'; text: string}
  | {kind: 'edit'; removed: string; added: string};

function groupIntoSegments(changes: Change[]): Segment[] {
  const segments: Segment[] = [];
  for (const change of changes) {
    if (!change.added && !change.removed) {
      segments.push({kind: 'equal', text: change.value});
      continue;
    }
    let edit = segments[segments.length - 1];
    if (edit?.kind !== 'edit') {
      edit = {kind: 'edit', removed: '', added: ''};
      segments.push(edit);
    }
    if (change.removed) {
      edit.removed += change.value;
    } else {
      edit.added += change.value;
    }
  }
  return segments;
}

/** 에디터가 자동으로 닫아 커서 뒤에 넣는 글자들. */
const AUTO_CLOSED = /^[)\]}"'`]+$/;

/**
 * 양옆 편집보다 짧은 같음 조각을 편집에 합친다.
 * 서로 다른 코드 사이에서 우연히 같은 글자 몇 개가 맞춰져 빨강과 회색 글자가 흩어지는 것을 막는다.
 * 문서 위치가 protectFrom 이상이고 자동으로 닫히는 글자로만 된 같음 조각은 합치지 않는다. start 는 첫 조각의 문서 위치다.
 */
function mergeTrivialEqualities(
  segments: Segment[],
  start: number,
  protectFrom: number
): Segment[] {
  let merged = true;
  while (merged) {
    merged = false;
    let offset = start;
    for (let index = 0; index < segments.length; index++) {
      const before = segments[index - 1];
      const equal = segments[index];
      const after = segments[index + 1];
      const equalStart = offset;
      offset +=
        equal.kind === 'equal' ? equal.text.length : equal.removed.length;
      if (
        equal.kind !== 'equal' ||
        before?.kind !== 'edit' ||
        after?.kind !== 'edit'
      ) {
        continue;
      }
      if (equalStart >= protectFrom && AUTO_CLOSED.test(equal.text)) {
        continue;
      }
      const size = equal.text.length;
      if (
        size < Math.max(before.removed.length, before.added.length) &&
        size < Math.max(after.removed.length, after.added.length)
      ) {
        segments.splice(index - 1, 3, {
          kind: 'edit',
          removed: before.removed + equal.text + after.removed,
          added: before.added + equal.text + after.added,
        });
        merged = true;
        break;
      }
    }
  }
  return segments;
}

class OperationBuilder {
  readonly operations: Operation[] = [];
  private offset = 0;

  /** 지금까지 지나온 문서 위치. */
  get position(): number {
    return this.offset;
  }

  keep(length: number): void {
    if (length === 0) {
      return;
    }
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === 'equal') {
      last.end += length;
    } else {
      this.operations.push({
        kind: 'equal',
        start: this.offset,
        end: this.offset + length,
      });
    }
    this.offset += length;
  }

  delete(length: number): void {
    if (length === 0) {
      return;
    }
    const pending = this.operations[this.operations.length - 1];
    if (pending?.kind === 'insert') {
      this.operations.pop();
    }
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === 'delete') {
      last.end += length;
    } else {
      this.operations.push({
        kind: 'delete',
        start: this.offset,
        end: this.offset + length,
      });
    }
    this.offset += length;
    if (pending?.kind === 'insert') {
      this.operations.push({
        kind: 'insert',
        at: this.offset,
        text: pending.text,
      });
    }
  }

  insert(text: string): void {
    if (text === '') {
      return;
    }
    const last = this.operations[this.operations.length - 1];
    if (last?.kind === 'insert') {
      last.text += text;
    } else {
      this.operations.push({kind: 'insert', at: this.offset, text});
    }
  }
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** 공통 접두 길이. 서로게이트 쌍 가운데서 끊기면 한 칸 물린다. */
function measureCommonPrefix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let length = 0;
  while (length < limit && left[length] === right[length]) {
    length++;
  }
  return length > 0 && isHighSurrogate(left.charCodeAt(length - 1))
    ? length - 1
    : length;
}

/** 공통 접미 길이. 서로게이트 쌍 가운데서 끊기면 한 칸 물린다. */
function measureCommonSuffix(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let length = 0;
  while (
    length < limit &&
    left[left.length - 1 - length] === right[right.length - 1 - length]
  ) {
    length++;
  }
  return length > 0 && isLowSurrogate(left.charCodeAt(left.length - length))
    ? length - 1
    : length;
}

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

const WORD_CHARACTER = /[\p{L}\p{N}_$]/u;
const LEADING_WORD = /^[\p{L}\p{N}_$]*/u;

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

/** 칠 곳으로 세지 않을 조각인지 가린다. targetStart 는 그 조각이 시작하는 정답 위치다. */
export type OptionalEdit = (
  operation: Operation,
  targetStart: number
) => boolean;

/**
 * 아직 칠 곳의 문서 위치 목록. 붙어 있는 delete 와 insert 는 한 곳으로 센다.
 * 줄 시작에 줄을 통째로 넣는 insert 는 앞 줄 끝을 칠 곳으로 삼는다.
 * optional 이 참인 조각은 세지 않고, 붙어 있는 delete 와 insert 는 둘 다 참일 때만 뺀다.
 */
export function findSpots(
  documentText: string,
  operations: Operation[],
  optional?: OptionalEdit
): number[] {
  const result: number[] = [];
  let targetOffset = 0;
  for (let index = 0; index < operations.length; index++) {
    const operation = operations[index];
    if (operation.kind === 'equal') {
      targetOffset += operation.end - operation.start;
    } else if (operation.kind === 'delete') {
      const next = operations[index + 1];
      const paired =
        next?.kind === 'insert' && next.at === operation.end ? next : undefined;
      const skipped =
        optional !== undefined &&
        optional(operation, targetOffset) &&
        (!paired || optional(paired, targetOffset));
      if (!skipped) {
        result.push(operation.start);
      }
      if (paired) {
        targetOffset += paired.text.length;
        index++;
      }
    } else {
      if (!optional?.(operation, targetOffset)) {
        const insertsWholeLines =
          operation.text.endsWith('\n') &&
          operations[index - 1]?.kind === 'equal' &&
          documentText[operation.at - 1] === '\n';
        result.push(insertsWholeLines ? operation.at - 1 : operation.at);
      }
      targetOffset += operation.text.length;
    }
  }
  return result;
}

/** 칠 곳 목록에서 커서 뒤 첫 칠 곳. 없으면 처음으로 돌아간다. 칠 곳이 없으면 undefined. */
export function findNextSpot(
  list: number[],
  cursor: number
): number | undefined {
  return list.find(spot => spot > cursor) ?? list[0];
}

/**
 * 문서 위치에 해당하는 정답 위치. 그 자리에 넣을 insert 가 있으면 그 insert 의 시작이고,
 * delete 안이면 delete 자리다.
 */
export function findTargetOffset(
  operations: Operation[],
  offset: number
): number {
  let target = 0;
  for (const operation of operations) {
    if (operation.kind === 'insert') {
      if (operation.at >= offset) {
        break;
      }
      target += operation.text.length;
    } else if (operation.end <= offset) {
      target +=
        operation.kind === 'equal' ? operation.end - operation.start : 0;
    } else {
      if (operation.kind === 'equal' && operation.start < offset) {
        target += offset - operation.start;
      }
      break;
    }
  }
  return target;
}

/** 빨갛게 칠할 문서 범위. 정답에 없는 글자다. */
export function listDeleteRanges(
  operations: Operation[]
): Array<[number, number]> {
  return operations.flatMap(operation =>
    operation.kind === 'delete'
      ? [[operation.start, operation.end] as [number, number]]
      : []
  );
}

export function findPosition(text: string, offset: number): Position {
  let line = 0;
  let lineStart = 0;
  for (
    let newline = text.indexOf('\n');
    newline !== -1 && newline < offset;
    newline = text.indexOf('\n', newline + 1)
  ) {
    line++;
    lineStart = newline + 1;
  }
  return {line, character: offset - lineStart};
}

export function findOffset(text: string, position: Position): number {
  let lineStart = 0;
  for (let line = 0; line < position.line; line++) {
    const newline = text.indexOf('\n', lineStart);
    if (newline === -1) {
      return text.length;
    }
    lineStart = newline + 1;
  }
  const lineEnd = text.indexOf('\n', lineStart);
  return Math.min(
    lineStart + position.character,
    lineEnd === -1 ? text.length : lineEnd
  );
}
