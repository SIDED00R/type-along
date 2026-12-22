import {promises as fs} from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import {isWithin} from '../repository/folders';
import * as git from '../repository/git';
import * as storage from '../repository/storage';
import {findOpenDocument} from './alignment';
import {Targets} from './targets';

/** root 안에 저장 안 된 문서가 있으면 알리고 false 를 돌려준다. 스냅샷은 디스크 내용으로 만들기 때문이다. */
export function requireSaved(root: string): boolean {
  const dirty = vscode.workspace.textDocuments
    .filter(
      document =>
        document.isDirty &&
        document.uri.scheme === 'file' &&
        isWithin(document.uri.fsPath, root)
    )
    .map(document => path.relative(root, document.uri.fsPath));
  if (dirty.length > 0) {
    vscode.window.showWarningMessage(
      `저장하지 않은 파일이 있어요: ${dirty.join(', ')}. 저장한 뒤 다시 실행하세요.`
    );
    return false;
  }
  return true;
}

/**
 * 작업 트리를 스냅샷한 커밋과 그 커밋이 base 와 다른 파일.
 * 다른 파일이 없거나, confirm 일 때 사용자가 되돌리기를 거절하거나 확인하는 동안 파일 목록이 달라졌으면 undefined 다.
 */
export async function snapshotTarget(
  repository: git.Repository,
  base: string,
  confirm: boolean
): Promise<{target: string; files: git.ChangedFile[]} | undefined> {
  await storage.refreshExcludes(repository);
  const target = await git.snapshotWorkingTree(
    repository,
    base,
    'type-along target'
  );
  const files = await git.listChangedFiles(repository, base, target);
  if (files.length === 0) {
    vscode.window.showInformationMessage('기준점과 달라진 파일이 없어요.');
    return undefined;
  }
  if (!confirm) {
    return {target, files};
  }
  if (!(await confirmRevert(files))) {
    return undefined;
  }
  // 확인 창이 떠 있는 동안 디스크에 쓰인 내용도 보관하도록 다시 스냅샷한다.
  const again = await git.snapshotWorkingTree(
    repository,
    base,
    'type-along target'
  );
  const againFiles = await git.listChangedFiles(repository, base, again);
  if (!haveSameFiles(files, againFiles)) {
    vscode.window.showWarningMessage(
      '확인하는 동안 바뀐 파일 목록이 달라졌어요. LLM 작업이 끝난 뒤 다시 실행하세요.'
    );
    return undefined;
  }
  return {target: again, files: againFiles};
}

async function confirmRevert(files: git.ChangedFile[]): Promise<boolean> {
  const fileLines = files
    .map(file => `${git.LABEL_BY_STATUS[file.status]}  ${file.path}`)
    .join('\n');
  const answer = await vscode.window.showWarningMessage(
    `바뀐 파일 ${files.length}개를 기준점으로 되돌릴까요?`,
    {
      modal: true,
      detail: `${fileLines}\n\nLLM이 만든 내용은 git에 보관해 두고, 되돌린 파일을 하나씩 따라 칩니다. 새 파일은 빈 파일이 됩니다.`,
    },
    '되돌리기'
  );
  return answer === '되돌리기';
}

function haveSameFiles(
  left: git.ChangedFile[],
  right: git.ChangedFile[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (file, index) =>
        file.status === right[index].status && file.path === right[index].path
    )
  );
}

/** 바뀐 파일을 base 내용으로 되돌리고 새 파일은 빈 파일로 둔다. 실패하면 LLM 버전을 되살리는 방법을 담아 던진다. */
export async function revertWorkingTree(
  repository: git.Repository,
  base: string,
  target: string,
  files: git.ChangedFile[]
): Promise<void> {
  try {
    await git.restoreWorkingTree(
      repository,
      base,
      files.filter(file => file.status !== 'A').map(file => file.path)
    );
    for (const file of files.filter(file => file.status === 'A')) {
      await fs.writeFile(path.join(repository.root, file.path), '');
    }
  } catch (error) {
    const commit = target.slice(0, 10);
    throw new Error(
      `작업 트리를 되돌리다 실패했어요(${formatErrorMessage(error)}). LLM 버전은 커밋 ${commit}에 보관돼 있어요. ` +
        `Type Along: 따라치기 시작을 다시 실행하면 이어서 열고, ` +
        `되살리려면 ${git.formatCommandPrefix(repository)} restore --source=${commit} -- <경로>`,
      {cause: error}
    );
  }
}

/** files 를 LLM 버전으로 채우고 저장한다. LLM 이 지운 파일은 지운다. target 은 LLM 버전 커밋, targets 는 그 텍스트다. */
export async function fillWithTarget(
  repository: git.Repository,
  target: string,
  targets: Targets,
  files: git.ChangedFile[]
): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  const editedDocuments: vscode.TextDocument[] = [];
  const closedFiles: string[] = [];
  for (const file of files) {
    const uri = vscode.Uri.file(path.join(repository.root, file.path));
    const document = findOpenDocument(uri);
    if (file.status === 'D') {
      edit.deleteFile(uri, {ignoreIfNotExists: true});
    } else if (document) {
      const text = targets.readText(file.path);
      const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length)
      );
      edit.replace(
        uri,
        fullRange,
        document.eol === vscode.EndOfLine.CRLF
          ? text.replace(/\n/g, '\r\n')
          : text
      );
      editedDocuments.push(document);
    } else {
      closedFiles.push(file.path);
    }
  }
  // 실측: 빈 WorkspaceEdit 은 applyEdit 가 false 를 돌려주고, WorkspaceEdit.size 는 파일 삭제를 세지 않는다.
  const hasEdits =
    editedDocuments.length > 0 || files.some(file => file.status === 'D');
  if (hasEdits && !(await vscode.workspace.applyEdit(edit))) {
    throw new Error(
      'LLM 버전으로 채우지 못했어요. 파일을 잡고 있는 프로그램이 없는지 확인한 뒤 다시 실행하세요.'
    );
  }
  await saveDocuments(editedDocuments);
  await git.restoreWorkingTree(repository, target, closedFiles);
}

/** 문서를 차례로 저장한다. 저장하지 못한 문서가 나오면 던진다. */
export async function saveDocuments(
  documents: vscode.TextDocument[]
): Promise<void> {
  for (const document of documents) {
    if (!(await document.save())) {
      throw new Error(
        `${vscode.workspace.asRelativePath(document.uri)} 를 저장하지 못했어요. 다시 실행하세요.`
      );
    }
  }
}
