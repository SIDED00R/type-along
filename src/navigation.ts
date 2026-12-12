import {existsSync} from 'node:fs';
import * as vscode from 'vscode';
import {nextSpot, positionAt} from './aligner';
import {practiceOf} from './practice';
import {Session} from './session';
import {practicePathOf} from './targetView';

/**
 * 목록에서 고른 파일을 열고 첫 칠 곳으로 커서를 옮긴다. 지운 파일이 아니면 LLM 버전을 옆 창에 연다.
 * 활성 편집기가 LLM 버전이면 그 파일을 따라 치는 편집기의 열(없으면 첫 열)에 연다.
 */
export async function openFile(
  session: Session,
  relativePath: string
): Promise<void> {
  const file = session.files.find(candidate => candidate.path === relativePath);
  if (!file) {
    return;
  }
  const uri = session.uriFor(file);
  if (file.status === 'D' && !existsSync(uri.fsPath)) {
    vscode.window.showInformationMessage('이미 지운 파일이에요.');
    return;
  }
  const editor = await vscode.window.showTextDocument(uri, {
    preview: false,
    viewColumn: columnBesideTarget(session),
  });
  const alignment = session.alignmentFor(editor.document);
  const first = alignment && practiceOf(alignment).spots[0];
  if (alignment && first !== undefined) {
    await moveCursor(editor, alignment.doc, first);
  }
  if (file.status !== 'D') {
    await vscode.commands.executeCommand(
      'typeAlong.showTarget',
      editor.document.uri
    );
  }
}

/** 활성 편집기가 LLM 버전이면 그 파일을 따라 치는 보이는 편집기의 열, 없으면 첫 열. 아니면 undefined 다. */
function columnBesideTarget(session: Session): vscode.ViewColumn | undefined {
  const active = vscode.window.activeTextEditor;
  const practicePath = active && practicePathOf(active.document.uri);
  if (practicePath === undefined) {
    return undefined;
  }
  const practice = vscode.window.visibleTextEditors.find(
    editor => session.fileFor(editor.document.uri)?.path === practicePath
  );
  return practice?.viewColumn ?? vscode.ViewColumn.One;
}

/**
 * 커서 뒤 다음 칠 곳으로 옮긴다. 파일 끝이면 처음으로 돌아간다.
 * 다음 칠 곳이 있으면 활성 편집기 그룹에 포커스를 준다.
 */
export async function goToNextSpot(session: Session): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const alignment =
    editor && session.alignmentFor(editor.document, editor.selection.active);
  if (!editor || !alignment || alignment.cursor === undefined) {
    vscode.window.showInformationMessage(
      '따라치기 목록의 파일을 연 뒤 실행하세요.'
    );
    return;
  }
  const spot = nextSpot(practiceOf(alignment).spots, alignment.cursor);
  if (spot !== undefined) {
    await vscode.commands.executeCommand(
      'workbench.action.focusActiveEditorGroup'
    );
    await moveCursor(editor, alignment.doc, spot);
    return;
  }
  const left = session.files.filter(
    file => !session.progress(file).done
  ).length;
  vscode.window.showInformationMessage(
    left > 0
      ? `이 파일은 다 쳤어요. 남은 파일 ${left}개`
      : '모든 파일을 다 쳤어요. Type Along: 세션 끝내기로 마무리하세요.'
  );
}

async function moveCursor(
  editor: vscode.TextEditor,
  doc: string,
  offset: number
): Promise<void> {
  const {line, character} = positionAt(doc, offset);
  const position = new vscode.Position(line, character);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(
    new vscode.Range(position, position),
    vscode.TextEditorRevealType.InCenterIfOutsideViewport
  );
  await vscode.commands.executeCommand('editor.action.inlineSuggest.trigger');
}
