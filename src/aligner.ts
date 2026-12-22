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

/** 줄 안 글자 diff 의 편집 수 상한. 넘으면 줄 가운데를 통째로 지우고 넣는 것으로 본다. */
const MAX_CHARACTER_EDITS = 400;

/** 줄 짝짓기 표의 칸 수 상한. 넘으면 순서대로 짝짓는다. */
const MAX_PAIRING_CELLS = 250_000;

/** 에디터가 자동으로 닫아 커서 뒤에 넣는 글자들. */
const AUTO_CLOSED = /^[)\]}"'`]+$/;

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** 맨 앞 UTF-8 BOM(U+FEFF)을 뗀다. VS Code 문서 텍스트에는 BOM 이 없다. */
export function stripByteOrderMark(text: string): string {
  return text.startsWith('﻿') ? text.slice(1) : text;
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
 * 줄 수가 다른 덩어리에서 지운 줄과 넣은 줄의 짝. 유사도 합이 가장 큰 짝들을 고르고,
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
