import * as vscode from 'vscode';

import {findGhost} from './ghost_text';
import {Session} from './session';

/**
 * 커서 자리의 회색 글자가 줄바꿈뿐이면 커서 뒤에 회색 ↵ 를 보여 준다.
 * 줄바꿈만 있는 인라인 완성은 줄 번호 없는 빈 줄로만 그려진다.
 */
export class NewlineHint implements vscode.Disposable {
  private readonly hintType = vscode.window.createTextEditorDecorationType({
    after: {
      contentText: '↵',
      color: new vscode.ThemeColor('editorGhostText.foreground'),
    },
  });
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.subscriptions = [
      this.hintType,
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

  private refresh(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.update(editor);
    }
  }

  private update(editor: vscode.TextEditor): void {
    const position = editor.selection.active;
    const alignment = this.session.alignDocument(editor.document, position);
    const extraLines = vscode.workspace
      .getConfiguration('typeAlong')
      .get<number>('ghostLines', 5);
    const ghost =
      alignment?.cursor === undefined
        ? undefined
        : findGhost(
            alignment.documentText,
            alignment.operations,
            alignment.cursor,
            extraLines
          );
    const onlyNewlines = ghost !== undefined && /^\n+$/.test(ghost.text);
    editor.setDecorations(
      this.hintType,
      onlyNewlines ? [new vscode.Range(position, position)] : []
    );
  }
}
