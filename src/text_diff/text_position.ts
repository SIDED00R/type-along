interface Position {
  line: number;
  character: number;
}

/** 텍스트의 [시작, 끝) 글자 위치. */
export type Range = [number, number];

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
