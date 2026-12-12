import {align, matchFinalNewline, normalizeLineEndings} from './aligner';
import {ChangedFile, readFile, Repository} from './git';
import {Targets, withoutByteOrderMark} from './targets';
import {linesOf, untypedRanges} from './untypedLines';

/** 세션 파일별로 LLM 이 기준점에서 바꾼 정답 줄. */
export class LlmChanges {
  private constructor(
    private readonly changed: Map<string, ReadonlySet<number>>
  ) {}

  static async load(
    repository: Repository,
    baseCommit: string,
    files: ChangedFile[],
    targets: Targets
  ): Promise<LlmChanges> {
    const changed = new Map<string, ReadonlySet<number>>();
    for (const file of files) {
      if (file.status === 'D') {
        continue;
      }
      const text =
        file.status === 'A'
          ? ''
          : await readFile(repository, baseCommit, file.path);
      const base = normalizeLineEndings(withoutByteOrderMark(text));
      changed.set(
        file.path,
        new Set(changedLines(base, targets.text(file.path)))
      );
    }
    return new LlmChanges(changed);
  }

  lines(file: string): ReadonlySet<number> {
    return this.changed.get(file) ?? new Set();
  }
}

/** base 를 target 으로 바꾼 diff 의 untypedRanges 가 걸친 target 줄. 파일 끝 줄바꿈 하나의 차이는 보지 않는다. */
export function changedLines(base: string, target: string): number[] {
  const matched = matchFinalNewline(target, base);
  return linesOf(matched, untypedRanges(base, align(base, matched)));
}
