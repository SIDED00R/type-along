import * as vscode from 'vscode';
import { Session } from './session';

/**
 * 따라칠 파일을 저장하거나 VS Code 에서 지울 때 모두 다 쳤는지 보고, 다 쳤으면 세션을 끝낸다.
 * 시작할 때 git 이 파일을 되돌리는 쓰기는 저장이 아니라서 보지 않는다.
 */
export class AutoFinish implements vscode.Disposable {
	private readonly subscriptions: vscode.Disposable[];

	constructor(session: Session, report: (task: Promise<void>) => void) {
		const check = (uris: readonly vscode.Uri[]) => {
			if (uris.some((uri) => session.fileFor(uri))) {
				report(session.finishIfComplete());
			}
		};
		this.subscriptions = [
			vscode.workspace.onDidSaveTextDocument((document) => check([document.uri])),
			vscode.workspace.onDidDeleteFiles((event) => check(event.files)),
		];
	}

	dispose(): void {
		vscode.Disposable.from(...this.subscriptions).dispose();
	}
}
