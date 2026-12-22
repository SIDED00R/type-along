import {existsSync, promises as fs} from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import * as git from './git';
import {
  findStorageProblem,
  listStoredRepositories,
  pickFolder,
  readStorageFolder,
  saveStorageFolder,
  StoredRepository,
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
  const current = readStorageFolder();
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
  const repositories = current ? await listStoredRepositories(current) : [];
  const moves = await planMoves(repositories, current, next);
  if (!moves) {
    return;
  }
  const leftovers = await relocate(moves, current ?? next, () =>
    saveStorageFolder(next)
  );
  reportMoved(next, moves.length, leftovers);
}

/**
 * repositories 를 next 로 옮길 목록. 끝내지 않은 세션이 남았거나, next 에 같은 이름의 폴더가 있거나,
 * next 를 저장 폴더로 쓸 수 없으면 알리고 undefined 를 돌려준다.
 */
async function planMoves(
  repositories: StoredRepository[],
  current: string | undefined,
  next: string
): Promise<Move[] | undefined> {
  const unfinished = current
    ? await findUnfinishedSessions(
        repositories.map(repository => repository.gitDirectory),
        current
      )
    : [];
  if (unfinished.length > 0) {
    const roots = repositories
      .filter(repository => unfinished.includes(repository.gitDirectory))
      .map(repository => repository.root);
    vscode.window.showWarningMessage(
      `끝내지 않은 따라치기 세션이 있어서 옮길 수 없어요: ${roots.join(', ')}. ` +
        '그 폴더를 열어 세션을 끝낸 뒤 바꾸세요.'
    );
    return undefined;
  }
  const moves = repositories.map(repository => ({
    from: repository.gitDirectory,
    to: path.join(next, path.basename(repository.gitDirectory)),
  }));
  const taken = moves
    .filter(move => existsSync(move.to))
    .map(move => path.basename(move.to));
  if (taken.length > 0) {
    vscode.window.showWarningMessage(
      `새 저장 폴더에 같은 이름의 폴더가 있어요: ${taken.join(', ')}. 다른 폴더를 고르세요.`
    );
    return undefined;
  }
  const problem = await findStorageProblem(
    next,
    repositories.map(repository => repository.root)
  );
  if (problem) {
    vscode.window.showWarningMessage(`${problem} 다른 폴더를 고르세요.`);
    return undefined;
  }
  return moves;
}

function reportMoved(
  next: string,
  moveCount: number,
  leftovers: string[]
): void {
  const moved =
    moveCount > 0
      ? `저장 폴더를 ${next} 로 바꾸고 기록 ${moveCount}개를 옮겼어요.`
      : `저장 폴더를 ${next} 로 바꿨어요.`;
  if (leftovers.length > 0) {
    vscode.window.showWarningMessage(
      `${moved} 옛 폴더에서 지우지 못한 것: ${leftovers.join(', ')}`
    );
  } else {
    vscode.window.showInformationMessage(moved);
  }
}

/** gitDirectories 중 끝내지 않은 세션의 target ref 가 있는 것. */
async function findUnfinishedSessions(
  gitDirectories: string[],
  store: string
): Promise<string[]> {
  const found: string[] = [];
  for (const gitDirectory of gitDirectories) {
    if (
      await git.resolveCommit({root: store, gitDirectory}, git.TARGET_REFERENCE)
    ) {
      found.push(gitDirectory);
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
    throw buildFailure(
      error,
      '옛 폴더로 되돌리지 못한 기록',
      await renameBack(renamed)
    );
  }
  try {
    await commit();
  } catch (error) {
    throw buildFailure(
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
    } catch (error) {
      console.warn(
        `Type Along: ${move.to} 를 옛 폴더로 되돌리지 못함: ${formatErrorMessage(error)}`
      );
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
  let startedCount = 0;
  try {
    for (const move of moves) {
      startedCount++;
      await fs.cp(move.from, move.to, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
    }
    if (
      (
        await findUnfinishedSessions(
          moves.map(move => move.from),
          store
        )
      ).length > 0
    ) {
      throw new Error('옮기는 사이 따라치기 세션이 시작됐어요');
    }
    await commit();
  } catch (error) {
    throw buildFailure(
      error,
      '지우지 못한 사본',
      await removeAll(moves.slice(0, startedCount).map(move => move.to))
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
    } catch (error) {
      console.warn(
        `Type Along: ${folder} 를 지우지 못함: ${formatErrorMessage(error)}`
      );
      failed.push(folder);
    }
  }
  return failed;
}

function buildFailure(
  error: unknown,
  label: string,
  leftovers: string[]
): Error {
  const rest = leftovers.length > 0 ? ` ${label}: ${leftovers.join(', ')}` : '';
  return new Error(
    `저장 위치를 바꾸지 못했어요(${formatErrorMessage(error)}). 저장 폴더 설정은 그대로예요.${rest}`,
    {cause: error}
  );
}
