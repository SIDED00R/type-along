import * as vscode from 'vscode';

import {Session} from '../session/session';
import {findTargetOffset} from '../text_diff/aligner';
import {findOffset, findPosition} from '../text_diff/text_position';
import {findTargetEditor} from './target_view';

/**
 * 따라 치는 편집기의 커서 자리에 해당하는 정답 줄이 옆 창 LLM 버전에서도 화면의 같은 높이에 오도록 옆 창을 스크롤한다.
 * 커서가 화면 밖이면 맨 위 줄을 기준으로 맞춘다.
 */
export class TargetSynchronizer implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly session: Session) {
    this.subscriptions = [
      vscode.window.onDidChangeTextEditorSelection(event =>
        this.synchronize(event.textEditor)
      ),
      vscode.window.onDidChangeTextEditorVisibleRanges(event =>
        this.synchronize(event.textEditor)
      ),
      vscode.window.onDidChangeVisibleTextEditors(editors =>
        editors.forEach(editor => this.synchronize(editor))
      ),
    ];
  }

  dispose(): void {
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  private synchronize(editor: vscode.TextEditor): void {
    const file = this.session.findFile(editor.document.uri);
    const side = file && findTargetEditor(file);
    const visible = editor.visibleRanges[0];
    const sideVisible = side?.visibleRanges[0];
    const alignment =
      side &&
      this.session.alignDocument(editor.document, editor.selection.active);
    if (!side || !visible || !sideVisible || !alignment) {
      return;
    }
    const anchor = visible.contains(editor.selection.active)
      ? editor.selection.active
      : visible.start;
    const targetLine = findPosition(
      alignment.target,
      findTargetOffset(
        alignment.operations,
        findOffset(alignment.documentText, anchor)
      )
    ).line;
    const top =
      Math.max(0, targetLine - (anchor.line - visible.start.line)) +
      measureRevealMargin(side, sideVisible);
    side.revealRange(
      new vscode.Range(top, 0, top, 0),
      vscode.TextEditorRevealType.AtTop
    );
  }
}

/**
 * AtTop 으로 보여 줄 줄 위에 비워 두는 줄 수.
 * min(화면 줄 수 / 2, max(editor.cursorSurroundingLines, 끈적 스크롤이 켜져 있으면 editor.stickyScroll.maxLineCount)) 이고,
 * 화면 줄 수는 보이는 범위의 첫 줄과 끝 줄의 차이로 셈하며 소수는 올린다.
 */
function measureRevealMargin(
  editor: vscode.TextEditor,
  visible: vscode.Range
): number {
  const settings = vscode.workspace.getConfiguration('editor', editor.document);
  const surrounding = clampInteger(
    settings.get('cursorSurroundingLines'),
    0,
    1073741824,
    0
  );
  const sticky = settings.get<boolean>('stickyScroll.enabled', true)
    ? clampInteger(settings.get('stickyScroll.maxLineCount'), 1, 20, 5)
    : 0;
  return Math.ceil(
    Math.min(
      (visible.end.line - visible.start.line) / 2,
      Math.max(surrounding, sticky)
    )
  );
}

function clampInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  fallback: number
): number {
  const integer =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.floor(value)
      : fallback;
  return Math.min(maximum, Math.max(minimum, integer));
}
