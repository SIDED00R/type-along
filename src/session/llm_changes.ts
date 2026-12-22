import {ChangedFile, readFile, Repository} from '../repository/git';
import {
  align,
  matchFinalNewline,
  normalizeLineEndings,
  stripByteOrderMark,
} from '../text_diff/aligner';
import {findUntypedRanges} from '../text_diff/spots';
import {findCoveredLines} from '../text_diff/text_position';
import {Targets} from './targets';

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
      const base = normalizeLineEndings(stripByteOrderMark(text));
      changed.set(
        file.path,
        new Set(findChangedLines(base, targets.readText(file.path)))
      );
    }
    return new LlmChanges(changed);
  }

  readLines(file: string): ReadonlySet<number> {
    return this.changed.get(file) ?? new Set();
  }
}

/** base 를 target 으로 바꾼 diff 의 findUntypedRanges 가 걸친 target 줄. 파일 끝 줄바꿈 하나의 차이는 보지 않는다. */
function findChangedLines(base: string, target: string): number[] {
  const matched = matchFinalNewline(target, base);
  return findCoveredLines(
    matched,
    findUntypedRanges(base, align(base, matched))
  );
}
