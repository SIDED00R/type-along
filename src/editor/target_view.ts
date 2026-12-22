import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import {ChangedFile} from '../repository/git';
import {Session} from '../session/session';

const SCHEME = 'type-along-target';
/** 탭 이름에 붙여 따라 치는 파일과 구별한다. */
const LABEL_SUFFIX = ' (LLM 버전)';

/** file 의 LLM 버전을 띄운 보이는 편집기. */
export function findTargetEditor(
  file: ChangedFile
): vscode.TextEditor | undefined {
  const targetPath = buildTargetPath(file);
  return vscode.window.visibleTextEditors.find(
    editor =>
      editor.document.uri.scheme === SCHEME &&
      editor.document.uri.path === targetPath
  );
}

/** uri 가 LLM 버전 문서면 그 따라칠 파일의 경로, 아니면 undefined. */
export function readPracticePath(uri: vscode.Uri): string | undefined {
  return uri.scheme === SCHEME
    ? uri.path.slice(1, -LABEL_SUFFIX.length)
    : undefined;
}

/** LLM 버전 문서 URI 의 path. */
function buildTargetPath(file: ChangedFile): string {
  return `/${file.path}${LABEL_SUFFIX}`;
}

/** 따라칠 파일의 LLM 버전 전체를 옆 창에 읽기 전용으로 보여 준다. */
export class TargetView
  implements vscode.TextDocumentContentProvider, vscode.Disposable
{
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.subscriptions = [
      vscode.workspace.registerTextDocumentContentProvider(SCHEME, this),
      session.onDidChangeActive(active => {
        this.updateButton();
        if (!active) {
          this.closeTabs();
        }
      }),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  /** URI 의 path 는 `/파일 경로 (LLM 버전)`, query 는 그 세션의 target 커밋이다. */
  provideTextDocumentContent(uri: vscode.Uri): string {
    const filePath = readPracticePath(uri);
    const file = this.session.files.find(
      candidate => candidate.path === filePath
    );
    if (!file || uri.query !== this.session.targetCommit) {
      return '따라치기 세션이 끝나서 LLM 버전을 보여 줄 수 없어요.';
    }
    return this.session.readTargetText(file);
  }

  /**
   * resource 편집기 파일의 LLM 버전을 그 편집기 옆 창에 열고, 포커스는 옮기지 않는다.
   * 제목 줄 버튼은 그 편집기의 URI 를 넘기고, 명령 팔레트에서 부르면 인자가 없어 활성 편집기를 쓴다.
   */
  async show(resource?: unknown): Promise<void> {
    const editor = findEditor(resource);
    const file = editor && this.session.findFile(editor.document.uri);
    if (!editor || !file || file.status === 'D') {
      vscode.window.showInformationMessage(
        '따라치기 목록에서 추가되거나 수정된 파일을 연 뒤 실행하세요.'
      );
      return;
    }
    const uri = vscode.Uri.from({
      scheme: SCHEME,
      path: buildTargetPath(file),
      query: this.session.targetCommit,
    });
    let document = await vscode.workspace.openTextDocument(uri);
    // 탭 이름 뒤에 붙인 글자 때문에 확장자로 언어를 알 수 없어 따라 치는 파일의 언어를 쓴다.
    if (document.languageId !== editor.document.languageId) {
      document = await vscode.languages.setTextDocumentLanguage(
        document,
        editor.document.languageId
      );
    }
    const column =
      editor === vscode.window.activeTextEditor ||
      editor.viewColumn === undefined
        ? vscode.ViewColumn.Beside
        : editor.viewColumn + 1;
    await vscode.window.showTextDocument(document, {
      viewColumn: column,
      preserveFocus: true,
      preview: false,
    });
  }

  /** 편집기 제목 줄의 버튼은 따라칠 파일 중 지운 파일이 아닌 것에만 보인다. */
  private updateButton(): void {
    const paths = this.session.files
      .filter(file => file.status !== 'D')
      .map(file => this.session.buildUri(file).fsPath);
    vscode.commands.executeCommand(
      'setContext',
      'typeAlong.targetPaths',
      paths
    );
  }

  /** 세션이 끝나면 열려 있는 LLM 버전 탭을 닫는다. */
  private closeTabs(): void {
    const tabs = vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .filter(
        tab =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.scheme === SCHEME
      );
    if (tabs.length > 0) {
      vscode.window.tabGroups
        .close(tabs, true)
        .then(undefined, (error: unknown) => {
          console.error('Type Along: LLM 버전 탭을 닫지 못함', error);
          vscode.window.showWarningMessage(
            `Type Along: LLM 버전 탭을 닫지 못했어요(${formatErrorMessage(error)}).`
          );
        });
    }
  }
}

/** resource 가 URI 면 그 문서를 띄운 편집기, 아니면 활성 편집기. 같은 문서가 활성 편집기에 있으면 그것을 고른다. */
function findEditor(resource: unknown): vscode.TextEditor | undefined {
  const active = vscode.window.activeTextEditor;
  if (
    !(resource instanceof vscode.Uri) ||
    active?.document.uri.toString() === resource.toString()
  ) {
    return active;
  }
  return vscode.window.visibleTextEditors.find(
    editor => editor.document.uri.toString() === resource.toString()
  );
}
