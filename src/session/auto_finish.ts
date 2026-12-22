import * as vscode from 'vscode';

import {isWithin} from '../repository/folders';
import {Session} from './session';

/**
 * 따라칠 파일을 저장하거나, 따라칠 파일이나 그 파일이 든 폴더를 VS Code 에서 지울 때 모두 다 쳤는지 보고, 다 쳤으면 세션을 끝낸다.
 * 시작할 때 git 이 파일을 되돌리는 쓰기는 저장이 아니라서 보지 않는다.
 */
export class AutoFinish implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[];

  constructor(session: Session, report: (task: Promise<void>) => void) {
    this.subscriptions = [
      vscode.workspace.onDidSaveTextDocument(document => {
        if (session.findFile(document.uri)) {
          report(session.finishIfComplete());
        }
      }),
      // 폴더를 지우면 event.files 에는 폴더 URI 하나만 온다.
      vscode.workspace.onDidDeleteFiles(event => {
        const deletedSessionFile = event.files.some(
          uri =>
            uri.scheme === 'file' &&
            session.files.some(file =>
              isWithin(session.buildUri(file).fsPath, uri.fsPath)
            )
        );
        if (deletedSessionFile) {
          report(session.finishIfComplete());
        }
      }),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }
}
