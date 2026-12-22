import * as vscode from 'vscode';

import {Session} from '../session/session';
import {findNextWord} from '../text_diff/ghost_text';
import {findPosition} from '../text_diff/text_position';

/** 따라칠 파일에서 정답의 다음 단어 하나를 자동완성 목록에 골라 둔 항목으로 내놓는다. */
export class NextWordCompletion implements vscode.CompletionItemProvider {
  constructor(private readonly session: Session) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const alignment = this.session.alignDocument(document, position);
    if (!alignment || alignment.cursor === undefined) {
      return undefined;
    }
    const next = findNextWord(
      alignment.documentText,
      alignment.operations,
      alignment.cursor
    );
    if (!next) {
      return undefined;
    }
    const start = findPosition(alignment.documentText, next.start);
    const end = findPosition(alignment.documentText, next.end);
    const item = new vscode.CompletionItem(
      {label: next.word, description: '따라치기'},
      vscode.CompletionItemKind.Text
    );
    item.range = new vscode.Range(
      start.line,
      start.character,
      end.line,
      end.character
    );
    item.preselect = true;
    item.sortText = '\u0000';
    return [item];
  }
}
