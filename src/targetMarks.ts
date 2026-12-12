import * as vscode from 'vscode';
import {ChangedFile} from './git';
import {
  DONE_BACKGROUND,
  DONE_RULER,
  REMAINING_BACKGROUND,
  REMAINING_RULER,
} from './markColors';
import {practiceOf} from './practice';
import {Session} from './session';
import {practicePathOf} from './targetView';
import {linesOf, untypedRanges} from './untypedLines';

/** LLM 버전의 줄 번호들. */
export interface TargetLines {
  /** LLM 이 바꾼 줄 중 문서가 정답과 다른 곳(주석 포함)이 걸치지 않은 줄. */
  done: number[];
  /** 칠 곳(practiceOf 의 pending)이 걸친 줄. */
  remaining: number[];
}

/**
 * 옆 창 LLM 버전에서 다 친 줄과 남은 줄을 다른 색으로 칠한다.
 * 주석만 남아 건너뛰어도 되는 줄은 어느 쪽으로도 칠하지 않는다.
 */
export class TargetMarks implements vscode.Disposable {
  private readonly doneType = vscode.window.createTextEditorDecorationType({
    backgroundColor: DONE_BACKGROUND,
    isWholeLine: true,
    overviewRulerColor: DONE_RULER,
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });
  private readonly remainingType = vscode.window.createTextEditorDecorationType(
    {
      backgroundColor: REMAINING_BACKGROUND,
      isWholeLine: true,
      overviewRulerColor: REMAINING_RULER,
      overviewRulerLane: vscode.OverviewRulerLane.Center,
    }
  );
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.subscriptions = [
      this.doneType,
      this.remainingType,
      session.onDidChangeActive(() => this.refresh()),
      session.onDidChangeProgress(() => this.refresh()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
      vscode.window.onDidChangeTextEditorSelection(event => {
        if (session.fileFor(event.textEditor.document.uri)) {
          this.refresh();
        }
      }),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  /** file 의 LLM 버전에서 다 친 줄과 남은 줄. 그 파일을 따라 치는 편집기가 보이면 그 커서 자리로 계산한다. */
  linesFor(file: ChangedFile): TargetLines | undefined {
    const editor = practiceEditor(this.session, file);
    const alignment = editor
      ? this.session.alignmentFor(editor.document, editor.selection.active)
      : this.session.alignmentOf(file);
    if (!alignment) {
      return undefined;
    }
    const untyped = new Set(
      linesOf(alignment.target, untypedRanges(alignment.doc, alignment.ops))
    );
    return {
      done: [...this.session.changedLines(file)]
        .filter(line => !untyped.has(line))
        .sort((left, right) => left - right),
      remaining: linesOf(alignment.target, practiceOf(alignment).pending),
    };
  }

  private refresh(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const practicePath = practicePathOf(editor.document.uri);
      if (practicePath !== undefined) {
        this.update(editor, practicePath);
      }
    }
  }

  private update(side: vscode.TextEditor, practicePath: string): void {
    const file = this.session.files.find(
      candidate => candidate.path === practicePath
    );
    const lines =
      file && side.document.uri.query === this.session.targetCommit
        ? this.linesFor(file)
        : undefined;
    const ranges = (list: number[] = []) =>
      list
        .filter(line => line < side.document.lineCount)
        .map(line => new vscode.Range(line, 0, line, 0));
    side.setDecorations(this.doneType, ranges(lines?.done));
    side.setDecorations(this.remainingType, ranges(lines?.remaining));
  }
}

/** file 을 따라 치는 보이는 편집기. 활성 편집기가 그 파일이면 그것을 고른다. */
function practiceEditor(
  session: Session,
  file: ChangedFile
): vscode.TextEditor | undefined {
  const isPractice = (editor: vscode.TextEditor) =>
    session.fileFor(editor.document.uri)?.path === file.path;
  const active = vscode.window.activeTextEditor;
  return active && isPractice(active)
    ? active
    : vscode.window.visibleTextEditors.find(isPractice);
}
