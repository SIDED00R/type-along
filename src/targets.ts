import {normalizeLineEndings} from './aligner';
import {ChangedFile, readFile, Repository} from './git';

/** 맨 앞 UTF-8 BOM(U+FEFF)을 뗀다. VS Code 문서 텍스트에는 BOM 이 없다. */
export function stripByteOrderMark(text: string): string {
  return text.startsWith('﻿') ? text.slice(1) : text;
}

/** 세션 파일별 정답(LLM 버전) 텍스트. BOM 을 떼고 줄바꿈은 LF 로 맞춘다. 삭제된 파일의 정답은 빈 문자열이다. */
export class Targets {
  private constructor(private readonly texts: Map<string, string>) {}

  static async load(
    repository: Repository,
    targetCommit: string,
    files: ChangedFile[]
  ): Promise<Targets> {
    const texts = new Map<string, string>();
    for (const file of files) {
      const text =
        file.status === 'D'
          ? ''
          : await readFile(repository, targetCommit, file.path);
      texts.set(file.path, normalizeLineEndings(stripByteOrderMark(text)));
    }
    return new Targets(texts);
  }

  readText(file: string): string {
    return this.texts.get(file) ?? '';
  }
}
