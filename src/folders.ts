import {realpathSync} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** child 가 parent 와 같거나 그 안에 있는지. */
export function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/** 정션과 심볼릭 링크를 푼 실제 경로. 없거나 권한이 없는 경로처럼 실제 경로를 구하지 못하면 undefined. */
export function resolveRealPath(folder: string): string | undefined {
  try {
    return realpathSync.native(folder);
  } catch (error) {
    // 실제 경로를 구하지 못하는 경로는 적힌 경로로만 다룬다.
    if ((error as NodeJS.ErrnoException).syscall === 'realpath') {
      return undefined;
    }
    throw error;
  }
}

/** 적힌 경로나 실제 경로로 보아 같은 폴더인지. */
export function isSameFolder(left: string, right: string): boolean {
  if (path.relative(left, right) === '') {
    return true;
  }
  const realLeft = resolveRealPath(left);
  const realRight = resolveRealPath(right);
  return (
    realLeft !== undefined &&
    realRight !== undefined &&
    path.relative(realLeft, realRight) === ''
  );
}

/** 홈 폴더이거나 홈 폴더를 품은 폴더, 또는 드라이브 맨 위 폴더인지. 적힌 경로와 실제 경로를 모두 본다. */
export function isTooBroad(folder: string, home = os.homedir()): boolean {
  const homes = listResolvedPaths(home);
  return listResolvedPaths(folder).some(
    candidate =>
      homes.some(homePath => isWithin(homePath, candidate)) ||
      path.parse(candidate).root === candidate
  );
}

function listResolvedPaths(folder: string): string[] {
  const real = resolveRealPath(folder);
  return real ? [path.resolve(folder), real] : [path.resolve(folder)];
}
