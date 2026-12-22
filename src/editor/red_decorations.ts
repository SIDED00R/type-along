import * as vscode from 'vscode';

import {Session} from '../session/session';
import {judgePractice} from '../text_diff/practice';
import {findPosition} from '../text_diff/text_position';

const RED_BACKGROUND = 'rgba(255, 72, 72, 0.35)';
const RED_RULER = 'rgba(255, 72, 72, 0.8)';

interface RedRanges {
  characters: vscode.Range[];
  lines: vscode.Range[];
  newlines: vscode.Range[];
}

/**
 * judgePractice 가 정한 빨강 범위를 빨간 배경으로 칠한다. 줄바꿈까지 지울 줄이면 줄 배경을, 줄 끝 줄바꿈만 지울 거면 ↵ 표시를 쓴다.
 * 커서 줄에서 줄 시작부터 커서까지가 공백뿐이면 그 공백 안에 다 들어가는 빨강은 자동 들여쓰기로 보고 칠하지 않는다.
 */
export class RedDecorations implements vscode.Disposable {
  private readonly characterType = vscode.window.createTextEditorDecorationType(
    {
      backgroundColor: RED_BACKGROUND,
      overviewRulerColor: RED_RULER,
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    }
  );
  private readonly lineType = vscode.window.createTextEditorDecorationType({
    backgroundColor: RED_BACKGROUND,
    isWholeLine: true,
    overviewRulerColor: RED_RULER,
    overviewRulerLane: vscode.OverviewRulerLane.Right,
  });
  private readonly newlineType = vscode.window.createTextEditorDecorationType({
    after: {contentText: '↵', backgroundColor: RED_BACKGROUND},
  });
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.subscriptions = [
      this.characterType,
      this.lineType,
      this.newlineType,
      session.onDidChangeActive(() => this.refresh()),
      session.onDidChangeProgress(() => this.refresh()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
      vscode.window.onDidChangeTextEditorSelection(event =>
        this.update(event.textEditor)
      ),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  /** 커서가 position 에 있을 때 문서의 빨강 범위. 세션 파일이 아니면 undefined. */
  private findRanges(
    document: vscode.TextDocument,
    position?: vscode.Position
  ): RedRanges | undefined {
    const alignment = this.session.alignDocument(document, position);
    if (!alignment) {
      return undefined;
    }
    const deletes = judgePractice(alignment).red.filter(
      ([start, end]) =>
        !isPendingIndent(alignment.documentText, start, end, alignment.cursor)
    );
    return splitRanges(alignment.documentText, deletes);
  }

  private refresh(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.update(editor);
    }
  }

  private update(editor: vscode.TextEditor): void {
    const ranges = this.findRanges(
      editor.document,
      editor.selection.active
    ) ?? {
      characters: [],
      lines: [],
      newlines: [],
    };
    editor.setDecorations(this.characterType, ranges.characters);
    editor.setDecorations(this.lineType, ranges.lines);
    editor.setDecorations(this.newlineType, ranges.newlines);
  }
}

function isPendingIndent(
  documentText: string,
  start: number,
  end: number,
  cursor: number | undefined
): boolean {
  if (cursor === undefined || end > cursor) {
    return false;
  }
  const lineStart = documentText.lastIndexOf('\n', cursor - 1) + 1;
  return (
    start >= lineStart && /^[ \t]*$/.test(documentText.slice(lineStart, cursor))
  );
}

function splitRanges(
  documentText: string,
  deletes: Array<[number, number]>
): RedRanges {
  const result: RedRanges = {characters: [], lines: [], newlines: []};
  const buildRange = (startOffset: number, endOffset: number) => {
    const startPosition = findPosition(documentText, startOffset);
    const endPosition = findPosition(documentText, endOffset);
    return new vscode.Range(
      startPosition.line,
      startPosition.character,
      endPosition.line,
      endPosition.character
    );
  };
  for (const [start, end] of deletes) {
    let cursor = start;
    while (cursor < end) {
      const newline = documentText.indexOf('\n', cursor);
      const lineStop = newline === -1 ? documentText.length : newline + 1;
      const segmentEnd = Math.min(lineStop, end);
      const startsLine = cursor === 0 || documentText[cursor - 1] === '\n';
      const includesNewline = newline !== -1 && segmentEnd === newline + 1;
      if (startsLine && includesNewline) {
        result.lines.push(buildRange(cursor, cursor));
      } else {
        const textEnd = includesNewline ? newline : segmentEnd;
        if (textEnd > cursor) {
          result.characters.push(buildRange(cursor, textEnd));
        }
        if (includesNewline) {
          result.newlines.push(buildRange(newline, newline));
        }
      }
      cursor = segmentEnd;
    }
  }
  return result;
}
