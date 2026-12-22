import * as vscode from 'vscode';

import {Session} from '../session/session';
import {judgePractice} from '../text_diff/practice';
import {findCoveredLines} from '../text_diff/text_position';
import {REMAINING_RULER} from './mark_colors';

/** 따라 치는 편집기에서 칠 곳이 남은 줄의 여백에 막대를, 오른쪽 스크롤바에 눈금을 그린다. */
export class SpotMarks implements vscode.Disposable {
  private readonly markType: vscode.TextEditorDecorationType;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly session: Session,
    extensionUri: vscode.Uri
  ) {
    this.markType = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.joinPath(extensionUri, 'images', 'spot.svg'),
      overviewRulerColor: REMAINING_RULER,
      overviewRulerLane: vscode.OverviewRulerLane.Center,
    });
    this.subscriptions = [
      this.markType,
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

  /** 커서가 position 에 있을 때 칠 곳이 남은 줄 번호. 세션 파일이 아니면 undefined. */
  private findLines(
    document: vscode.TextDocument,
    position?: vscode.Position
  ): number[] | undefined {
    const alignment = this.session.alignDocument(document, position);
    if (!alignment) {
      return undefined;
    }
    return findCoveredLines(
      alignment.documentText,
      judgePractice(alignment).spots.map((spot): [number, number] => [
        spot,
        spot,
      ])
    );
  }

  private refresh(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.update(editor);
    }
  }

  private update(editor: vscode.TextEditor): void {
    const lines =
      this.findLines(editor.document, editor.selection.active) ?? [];
    editor.setDecorations(
      this.markType,
      lines.map(line => new vscode.Range(line, 0, line, 0))
    );
  }
}
