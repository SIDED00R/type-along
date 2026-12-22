import * as vscode from 'vscode';

import {Alignment} from '../session/alignment';
import {Session} from '../session/session';
import {findGhost} from '../text_diff/ghost_text';
import {findPosition} from '../text_diff/text_position';

/** 커서 자리에 다음 칠 코드를 회색 글자로 띄운다. */
export class GhostProvider implements vscode.InlineCompletionItemProvider {
  constructor(private readonly session: Session) {}

  provideInlineCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.InlineCompletionItem[] | undefined {
    const alignment = this.session.alignDocument(document, position);
    const ghost = alignment && findConfiguredGhost(alignment);
    if (!alignment || !ghost) {
      return undefined;
    }
    const end = findPosition(alignment.documentText, ghost.replaceEnd);
    // 실측: VS Code 1.148 은 줄바꿈으로 끝나는 회색 글자를 그리지 않을 때가 있다. 줄바꿈만 있는 회색 글자는 그대로 둔다.
    const text = /[^\n]\n+$/.test(ghost.text)
      ? ghost.text.replace(/\n+$/, '')
      : ghost.text;
    const range = new vscode.Range(
      position,
      new vscode.Position(end.line, end.character)
    );
    return [new vscode.InlineCompletionItem(text, range)];
  }
}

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
    const ghost = alignment && findConfiguredGhost(alignment);
    const onlyNewlines = ghost !== undefined && /^\n+$/.test(ghost.text);
    editor.setDecorations(
      this.hintType,
      onlyNewlines ? [new vscode.Range(position, position)] : []
    );
  }
}

/**
 * 커서 자리의 회색 글자. 커서 줄 뒤로 보일 줄 수는 typeAlong.ghostLines 설정을 따른다.
 * 보여 줄 글자가 없거나 커서 없이 계산한 alignment 면 undefined.
 */
function findConfiguredGhost(
  alignment: Alignment
): ReturnType<typeof findGhost> {
  if (alignment.cursor === undefined) {
    return undefined;
  }
  const extraLines = vscode.workspace
    .getConfiguration('typeAlong')
    .get<number>('ghostLines', 5);
  return findGhost(
    alignment.documentText,
    alignment.operations,
    alignment.cursor,
    extraLines
  );
}
