import {existsSync, promises as fs} from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import * as git from './git';
import {
  pickFolder,
  saveStorageFolder,
  storageFolder,
  storageProblem,
  storedRepositories,
} from './storage';

interface Move {
  from: string;
  to: string;
}

/**
 * 저장 폴더를 바꾸고 숨은 저장소를 새 폴더로 옮긴다.
 * busy 면 이 창의 세션이 숨은 저장소를 쓰고 있거나 기준점 잡기나 시작이 진행 중이라 바꾸지 않는다.
 * 끝내지 않은 세션이 남은 숨은 저장소가 있어도 바꾸지 않는다.
 */
export async function changeStorageFolder(
  busy: boolean,
  chosen?: string
): Promise<void> {
  if (busy) {
    vscode.window.showWarningMessage(
      '이 창의 따라치기 세션이 저장 폴더를 쓰고 있거나 기준점 잡기나 따라치기 시작이 진행 중이에요. ' +
        '세션을 끝내거나 진행 중인 일이 끝난 뒤 바꾸세요.'
    );
    return;
  }
  const current = storageFolder();
  const next =
    chosen ??
    (await pickFolder('새 저장 폴더 고르기', '여기로 옮기기', current));
  if (!next) {
    return;
  }
  if (current && path.relative(current, next) === '') {
    vscode.window.showInformationMessage('지금 쓰고 있는 저장 폴더예요.');
    return;
  }
  const repositories = current ? await storedRepositories(current) : [];
  const unfinished = current
    ? await withSession(
        repositories.map(repository => repository.gitDir),
        current
      )
    : [];
  if (unfinished.length > 0) {
    const roots = repositories
      .filter(repository => unfinished.includes(repository.gitDir))
      .map(repository => repository.root);
    vscode.window.showWarningMessage(
      `끝내지 않은 따라치기 세션이 있어서 옮길 수 없어요: ${roots.join(', ')}. ` +
        '그 폴더를 열어 세션을 끝낸 뒤 바꾸세요.'
    );
    return;
  }
  const moves = repositories.map(repository => ({
    from: repository.gitDir,
    to: path.join(next, path.basename(repository.gitDir)),
  }));
  const taken = moves
    .filter(move => existsSync(move.to))
    .map(move => path.basename(move.to));
  if (taken.length > 0) {
    vscode.window.showWarningMessage(
      `새 저장 폴더에 같은 이름의 폴더가 있어요: ${taken.join(', ')}. 다른 폴더를 고르세요.`
    );
    return;
  }
  const problem = await storageProblem(
    next,
    repositories.map(repository => repository.root)
  );
  if (problem) {
    vscode.window.showWarningMessage(`${problem} 다른 폴더를 고르세요.`);
    return;
  }
  const leftovers = await relocate(moves, current ?? next, () =>
    saveStorageFolder(next)
  );
  const moved =
    moves.length > 0
      ? `저장 폴더를 ${next} 로 바꾸고 기록 ${moves.length}개를 옮겼어요.`
      : `저장 폴더를 ${next} 로 바꿨어요.`;
  if (leftovers.length > 0) {
    vscode.window.showWarningMessage(
      `${moved} 옛 폴더에서 지우지 못한 것: ${leftovers.join(', ')}`
    );
  } else {
    vscode.window.showInformationMessage(moved);
  }
}

/** gitDirs 중 끝내지 않은 세션의 target ref 가 있는 것. */
async function withSession(
  gitDirs: string[],
  store: string
): Promise<string[]> {
  const found: string[] = [];
  for (const gitDir of gitDirs) {
    if (await git.resolveCommit({root: store, gitDir}, git.TARGET_REF)) {
      found.push(gitDir);
    }
  }
  return found;
}

/**
 * moves 를 모두 옮긴 뒤 commit 을 부른다. 같은 드라이브면 폴더째 옮기고, 다른 드라이브면 복사한다.
 * 옮기기나 commit 이 실패하면 옮긴 것을 되돌리고 던진다. 돌려주는 값은 지우지 못한 원본 경로다.
 */
async function relocate(
  moves: Move[],
  store: string,
  commit: () => Promise<void>
): Promise<string[]> {
  const renamed: Move[] = [];
  try {
    for (const move of moves) {
      await fs.rename(move.from, move.to);
      renamed.push(move);
    }
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'EXDEV' &&
      renamed.length === 0
    ) {
      return copyAll(moves, store, commit);
    }
    throw failure(
      error,
      '옛 폴더로 되돌리지 못한 기록',
      await renameBack(renamed)
    );
  }
  try {
    await commit();
  } catch (error) {
    throw failure(
      error,
      '옛 폴더로 되돌리지 못한 기록',
      await renameBack(renamed)
    );
  }
  return [];
}

/** 옮긴 폴더를 원래 자리로 되돌린다. 돌려주는 값은 되돌리지 못한 폴더의 지금 경로다. */
async function renameBack(renamed: Move[]): Promise<string[]> {
  const stuck: string[] = [];
  for (const move of [...renamed].reverse()) {
    try {
      await fs.rename(move.to, move.from);
    } catch {
      stuck.push(move.to);
    }
  }
  return stuck;
}

/**
 * 모두 복사하고 commit 한 뒤 원본을 지운다. 돌려주는 값은 지우지 못한 원본 경로다.
 * 복사나 commit 이 실패하거나 복사하는 사이 원본에 세션이 시작되면 사본을 지우고 던진다.
 */
async function copyAll(
  moves: Move[],
  store: string,
  commit: () => Promise<void>
): Promise<string[]> {
  let started = 0;
  try {
    for (const move of moves) {
      started++;
      await fs.cp(move.from, move.to, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    }
    if (
      (
        await withSession(
          moves.map(move => move.from),
          store
        )
      ).length > 0
    ) {
      throw new Error('옮기는 사이 따라치기 세션이 시작됐어요');
    }
    await commit();
  } catch (error) {
    throw failure(
      error,
      '지우지 못한 사본',
      await removeAll(moves.slice(0, started).map(move => move.to))
    );
  }
  return removeAll(moves.map(move => move.from));
}

/** 돌려주는 값은 지우지 못한 폴더다. */
async function removeAll(folders: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const folder of folders) {
    try {
      await fs.rm(folder, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    } catch {
      failed.push(folder);
    }
  }
  return failed;
}

function failure(error: unknown, label: string, leftovers: string[]): Error {
  const reason = error instanceof Error ? error.message : String(error);
  const rest = leftovers.length > 0 ? ` ${label}: ${leftovers.join(', ')}` : '';
  return new Error(
    `저장 위치를 바꾸지 못했어요(${reason}). 저장 폴더 설정은 그대로예요.${rest}`
  );
}
