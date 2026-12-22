import * as vscode from 'vscode';

import {Session} from '../session/session';

/** 활성 편집기가 따라칠 파일이면 상태 표시줄에 그 파일의 남은 곳 수를 보여 주고, 누르면 다음 칠 곳으로 간다. */
export class RemainingStatus implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    'typeAlong.remaining',
    vscode.StatusBarAlignment.Right,
    100
  );
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.item.name = 'Type Along 남은 곳';
    this.subscriptions = [
      this.item,
      session.onDidChangeActive(() => this.update()),
      session.onDidChangeProgress(() => this.update()),
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
    ];
    this.update();
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  private update(): void {
    const editor = vscode.window.activeTextEditor;
    const file = editor && this.session.findFile(editor.document.uri);
    if (!file) {
      this.item.hide();
      return;
    }
    const progress = this.session.measureProgress(file);
    if (progress.done) {
      this.item.text = '$(pass-filled) 따라치기 완료';
      this.item.tooltip = '이 파일은 다 쳤어요.';
      this.item.command = undefined;
    } else if (file.status === 'D') {
      this.item.text = '$(trash) 따라치기 파일을 지우면 완료';
      this.item.tooltip = 'LLM이 지운 파일이에요. 파일을 지우면 완료돼요.';
      this.item.command = undefined;
    } else {
      this.item.text = `$(edit) 따라치기 남은 곳 ${progress.remaining}`;
      this.item.tooltip = '누르면 다음 칠 곳으로 가요 (Alt+F5)';
      this.item.command = 'typeAlong.nextSpot';
    }
    this.item.show();
  }
}
