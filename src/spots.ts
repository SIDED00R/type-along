import {Operation} from './aligner';

/** 칠 곳으로 세지 않을 조각인지 가린다. targetStart 는 그 조각이 시작하는 정답 위치다. */
export type OptionalEdit = (
  operation: Operation,
  targetStart: number
) => boolean;

type Range = [number, number];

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
  spots: number[],
  cursor: number
): number | undefined {
  return spots.find(spot => spot > cursor) ?? spots[0];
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
