import {Operation, OptionalEdit} from './aligner';

type Range = [number, number];

/**
 * 문서가 아직 정답과 다른 곳의 정답 범위. insert 는 넣을 글자 범위이고, 줄을 통째로 지우지 않는 delete 는 그 자리(길이 0)다.
 * 줄을 통째로 지우는 delete 는 넣지 않는다.
 * optional 이 참인 조각은 빼고, 붙어 있는 delete 와 insert 는 둘 다 참일 때만 뺀다.
 */
export function findUntypedRanges(
  documentText: string,
  operations: Operation[],
  optional?: OptionalEdit
): Range[] {
  const result: Range[] = [];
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
      if (!skipped && paired) {
        result.push([targetOffset, targetOffset + paired.text.length]);
      } else if (
        !skipped &&
        !deletesWholeLines(documentText, operation.start, operation.end)
      ) {
        result.push([targetOffset, targetOffset]);
      }
      if (paired) {
        targetOffset += paired.text.length;
        index++;
      }
    } else {
      if (!optional?.(operation, targetOffset)) {
        result.push([targetOffset, targetOffset + operation.text.length]);
      }
      targetOffset += operation.text.length;
    }
  }
  return result;
}

/**
 * text 에서 ranges 가 걸친 줄 번호들. 오름차순이고 겹치지 않는다.
 * 길이 0 범위는 그 자리의 줄이다. 두 글자 이상이고 줄 가운데의 줄바꿈으로 시작하는 범위는 그 줄을 세지 않고,
 * 줄 시작의 빈 줄로 시작하는 범위는 그 빈 줄도 센다.
 */
export function findCoveredLines(text: string, ranges: Range[]): number[] {
  const lineStarts = [0];
  for (
    let newline = text.indexOf('\n');
    newline !== -1;
    newline = text.indexOf('\n', newline + 1)
  ) {
    lineStarts.push(newline + 1);
  }
  const lines = new Set<number>();
  for (const [start, end] of ranges) {
    const endsEarlierLine = start > 0 && text[start - 1] !== '\n';
    const first =
      end - start > 1 && text[start] === '\n' && endsEarlierLine
        ? start + 1
        : start;
    const lastLine = findLine(lineStarts, Math.max(first, end - 1));
    for (let line = findLine(lineStarts, first); line <= lastLine; line++) {
      lines.add(line);
    }
  }
  return [...lines].sort((left, right) => left - right);
}

function deletesWholeLines(
  documentText: string,
  start: number,
  end: number
): boolean {
  return (
    (start === 0 || documentText[start - 1] === '\n') &&
    documentText[end - 1] === '\n'
  );
}

/** offset 이 든 줄. lineStarts 는 각 줄의 시작 위치다. */
function findLine(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lineStarts[middle] <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}
