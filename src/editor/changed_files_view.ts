import * as path from 'node:path';

import * as vscode from 'vscode';

import {ChangedFile, ChangeStatus, LABEL_BY_STATUS} from '../repository/git';
import {Session} from '../session/session';

const ICON_BY_STATUS: Record<ChangeStatus, vscode.ThemeIcon> = {
  A: new vscode.ThemeIcon(
    'diff-added',
    new vscode.ThemeColor('gitDecoration.addedResourceForeground')
  ),
  M: new vscode.ThemeIcon(
    'diff-modified',
    new vscode.ThemeColor('gitDecoration.modifiedResourceForeground')
  ),
  D: new vscode.ThemeIcon(
    'diff-removed',
    new vscode.ThemeColor('gitDecoration.deletedResourceForeground')
  ),
};
const DONE_ICON = new vscode.ThemeIcon(
  'pass-filled',
  new vscode.ThemeColor('testing.iconPassed')
);

/** 탐색기 안 따라치기 파일 목록. */
export class ChangedFilesView
  implements vscode.TreeDataProvider<ChangedFile>, vscode.Disposable
{
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[];
  readonly onDidChangeTreeData = this.changed.event;

  constructor(private readonly session: Session) {
    this.subscriptions = [
      this.changed,
      session.onDidChangeActive(() => this.changed.fire()),
      session.onDidChangeProgress(() => this.changed.fire()),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  getChildren(element?: ChangedFile): ChangedFile[] {
    return element ? [] : [...this.session.files];
  }

  getTreeItem(file: ChangedFile): vscode.TreeItem {
    const progress = this.session.measureProgress(file);
    const folder = path.posix.dirname(file.path);
    let state: string;
    if (progress.done) {
      state = '완료';
    } else if (file.status === 'D') {
      state = '삭제 · 파일을 지우면 완료';
    } else {
      state = `${LABEL_BY_STATUS[file.status]} · 남은 곳 ${progress.remaining}`;
    }
    const item = new vscode.TreeItem(path.posix.basename(file.path));
    item.id = file.path;
    item.description = folder === '.' ? state : `${folder} · ${state}`;
    item.tooltip = `${file.path} (${LABEL_BY_STATUS[file.status]})`;
    item.iconPath = progress.done ? DONE_ICON : ICON_BY_STATUS[file.status];
    item.command = {
      command: 'typeAlong.openFile',
      title: '파일 열기',
      arguments: [file.path],
    };
    return item;
  }
}
