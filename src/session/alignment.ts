import {existsSync, readFileSync} from 'node:fs';

import * as vscode from 'vscode';

import {ChangedFile} from '../repository/git';
import {
  align,
  matchFinalNewline,
  normalizeLineEndings,
  Operation,
  stripByteOrderMark,
} from '../text_diff/aligner';
import {findCommentRanges} from '../text_diff/comments';
import {findOffset} from '../text_diff/text_position';
import {Targets} from './targets';

export interface Alignment {
  file: ChangedFile;
  /** 줄바꿈을 LF 로 맞춘 문서 텍스트. */
  documentText: string;
  /** 파일 끝 줄바꿈을 문서에 맞춘 정답. */
  target: string;
  operations: Operation[];
  /** diff 를 계산할 때 준 커서의 문서 위치. */
  cursor: number | undefined;
  /** 문서와 정답의 주석 범위. */
  documentComments: Array<[number, number]>;
  targetComments: Array<[number, number]>;
}

/** 세션 파일과 정답의 diff 를 계산한다. 열린 문서는 문서마다 마지막 결과 하나를 기억한다. */
export class Alignments {
  private readonly alignments = new Map<
    string,
    {version: number; alignment: Alignment}
  >();

  constructor(private readonly targets: Targets) {}

  /** 열린 문서와 정답의 diff. 문서 version 과 커서 위치가 같으면 계산해 둔 것을 돌려준다. */
  alignDocument(
    file: ChangedFile,
    document: vscode.TextDocument,
    position?: vscode.Position
  ): Alignment {
    const key = document.uri.toString();
    const cached = this.alignments.get(key);
    const sameVersion = cached?.version === document.version;
    const documentText = sameVersion
      ? cached.alignment.documentText
      : normalizeLineEndings(document.getText());
    const cursor = position && findOffset(documentText, position);
    if (sameVersion && cached.alignment.cursor === cursor) {
      return cached.alignment;
    }
    const target = matchFinalNewline(
      this.targets.readText(file.path),
      documentText
    );
    const documentComments = sameVersion
      ? cached.alignment.documentComments
      : findCommentRanges(documentText, file.path);
    const targetComments = sameVersion
      ? cached.alignment.targetComments
      : findCommentRanges(target, file.path);
    const alignment = {
      file,
      documentText,
      target,
      operations: align(documentText, target, cursor),
      cursor,
      documentComments,
      targetComments,
    };
    this.alignments.set(key, {version: document.version, alignment});
    return alignment;
  }

  /** 열린 문서가 있으면 그 내용으로, 없으면 디스크 파일로 계산한 diff. uri 는 file 의 위치다. */
  alignFile(file: ChangedFile, uri: vscode.Uri): Alignment {
    const document = findOpenDocument(uri);
    return document
      ? this.alignDocument(file, document)
      : this.alignDisk(file, uri);
  }

  /** 닫은 문서의 계산 결과를 버린다. */
  forget(document: vscode.TextDocument): void {
    this.alignments.delete(document.uri.toString());
  }

  private alignDisk(file: ChangedFile, uri: vscode.Uri): Alignment {
    const text = existsSync(uri.fsPath) ? readFileSync(uri.fsPath, 'utf8') : '';
    const documentText = normalizeLineEndings(stripByteOrderMark(text));
    const target = matchFinalNewline(
      this.targets.readText(file.path),
      documentText
    );
    return {
      file,
      documentText,
      target,
      operations: align(documentText, target),
      cursor: undefined,
      documentComments: findCommentRanges(documentText, file.path),
      targetComments: findCommentRanges(target, file.path),
    };
  }
}

export function findOpenDocument(
  uri: vscode.Uri
): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find(
    document => document.uri.toString() === uri.toString()
  );
}
