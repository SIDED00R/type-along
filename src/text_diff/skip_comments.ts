import {Operation} from './aligner';
import {OptionalEdit} from './spots';
import {Range} from './text_position';

/** ranges 에서 comments 와 겹치는 부분을 뺀 범위들. comments 는 시작 위치 순이어야 한다. */
export function subtractComments(ranges: Range[], comments: Range[]): Range[] {
  const result: Range[] = [];
  for (const [start, end] of ranges) {
    let position = start;
    for (const [commentStart, commentEnd] of comments) {
      if (commentEnd <= position) {
        continue;
      }
      if (commentStart >= end) {
        break;
      }
      if (commentStart > position) {
        result.push([position, commentStart]);
      }
      position = commentEnd;
    }
    if (position < end) {
      result.push([position, end]);
    }
  }
  return result;
}

/**
 * 주석 구역들. 주석 범위를 같은 줄의 바로 앞 공백·탭까지 넓히고,
 * 줄에 그 주석만 있으면 줄 끝 공백과 줄바꿈까지 넓힌다.
 */
export function findCommentZones(text: string, comments: Range[]): Range[] {
  return comments.map(([start, end]) => {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    let zoneStart = start;
    while (
      zoneStart > lineStart &&
      (text[zoneStart - 1] === ' ' || text[zoneStart - 1] === '\t')
    ) {
      zoneStart--;
    }
    const newline = text.indexOf('\n', end);
    const lineEnd = newline === -1 ? text.length : newline;
    const alone =
      zoneStart === lineStart && text.slice(end, lineEnd).trim() === '';
    return [
      zoneStart,
      alone && newline !== -1 ? newline + 1 : alone ? text.length : end,
    ];
  });
}

/**
 * 칠 곳으로 세지 않을 조각인지 가리는 함수.
 * delete 는 전부 문서 주석 구역 안이고, 그 자리의 정답 위치가 정답 주석 구역 안이거나 겹친 문서 주석을 통째로 지울 때다.
 * insert 는 전부 정답 주석 구역 안이고, 넣을 문서 위치가 문서 주석 구역 안이거나 겹친 정답 주석을 통째로 넣을 때다.
 */
export function buildCommentOnlyEdit(
  documentText: string,
  target: string,
  documentComments: Range[],
  targetComments: Range[]
): OptionalEdit {
  const documentZones = findCommentZones(documentText, documentComments);
  const targetZones = findCommentZones(target, targetComments);
  return (operation: Operation, targetStart: number) => {
    if (operation.kind === 'delete') {
      const range: Range = [operation.start, operation.end];
      return (
        isInside(range, documentZones) &&
        (isAtZone(target, targetZones, targetStart) ||
          coversAll(range, documentComments))
      );
    }
    if (operation.kind === 'insert') {
      const range: Range = [targetStart, targetStart + operation.text.length];
      return (
        isInside(range, targetZones) &&
        (isAtZone(documentText, documentZones, operation.at) ||
          coversAll(range, targetComments))
      );
    }
    return false;
  };
}

/**
 * 주석과 겹친 줄은 주석을 빼고 남은 게 공백뿐이면 버리고 아니면 줄 끝 공백을 지운 뒤,
 * 나머지 줄은 글자 그대로 두고 두 텍스트를 비교한다.
 */
export function isSameCode(
  documentText: string,
  target: string,
  documentComments: Range[],
  targetComments: Range[]
): boolean {
  return (
    stripComments(documentText, documentComments) ===
    stripComments(target, targetComments)
  );
}

function isInside(range: Range, zones: Range[]): boolean {
  return subtractComments([range], zones).length === 0;
}

/** position 이 어느 구역 안인지. 줄바꿈으로 끝나지 않는 구역은 끝 위치도 안으로 본다. */
function isAtZone(text: string, zones: Range[], position: number): boolean {
  return zones.some(
    ([start, end]) =>
      (start <= position && position < end) ||
      (position === end && text[end - 1] !== '\n')
  );
}

function coversAll([start, end]: Range, comments: Range[]): boolean {
  return comments.every(
    ([commentStart, commentEnd]) =>
      commentEnd <= start ||
      commentStart >= end ||
      (start <= commentStart && commentEnd <= end)
  );
}

function stripComments(text: string, comments: Range[]): string {
  const lines: string[] = [];
  let lineStart = 0;
  for (;;) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const touched = comments.some(
      ([start, end]) => start < lineEnd + 1 && end > lineStart
    );
    if (!touched) {
      lines.push(text.slice(lineStart, lineEnd));
    } else {
      const kept = subtractComments([[lineStart, lineEnd]], comments)
        .map(([from, to]) => text.slice(from, to))
        .join('')
        .trimEnd();
      if (kept.trim() !== '') {
        lines.push(kept);
      }
    }
    if (newline === -1) {
      return lines.join('\n');
    }
    lineStart = newline + 1;
  }
}
