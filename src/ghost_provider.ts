import * as vscode from 'vscode';

import {findGhost} from './ghost_text';
import {Session} from './session';
import {findPosition} from './text_position';

/** 커서 자리에 다음 칠 코드를 회색 글자로 띄운다. */
export class GhostProvider implements vscode.InlineCompletionItemProvider {
  constructor(private readonly session: Session) {}

  provideInlineCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.InlineCompletionItem[] | undefined {
    const alignment = this.session.alignDocument(document, position);
    if (!alignment || alignment.cursor === undefined) {
      return undefined;
    }
    const extraLines = vscode.workspace
      .getConfiguration('typeAlong')
      .get<number>('ghostLines', 5);
    const ghost = findGhost(
      alignment.documentText,
      alignment.operations,
      alignment.cursor,
      extraLines
    );
    if (!ghost) {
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
