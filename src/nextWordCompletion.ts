import * as vscode from 'vscode';
import {nextWordAt, positionAt} from './aligner';
import {Session} from './session';

/** 따라칠 파일에서 정답의 다음 단어 하나를 자동완성 목록에 골라 둔 항목으로 내놓는다. */
export class NextWordCompletion implements vscode.CompletionItemProvider {
  constructor(private readonly session: Session) {}

  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    const alignment = this.session.alignmentFor(document, position);
    if (!alignment || alignment.cursor === undefined) {
      return undefined;
    }
    const next = nextWordAt(alignment.doc, alignment.ops, alignment.cursor);
    if (!next) {
      return undefined;
    }
    const start = positionAt(alignment.doc, next.start);
    const end = positionAt(alignment.doc, next.end);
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
