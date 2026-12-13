import {Operation} from './aligner';
import {ChangedFile} from './git';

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
