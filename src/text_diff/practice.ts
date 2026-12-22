import {Operation} from './aligner';
import {
  buildCommentOnlyEdit,
  findCommentZones,
  isSameCode,
  subtractComments,
} from './skip_comments';
import {
  findSpots,
  findUntypedRanges,
  listDeleteRanges,
  OptionalEdit,
} from './spots';
import {Range} from './text_position';

/** 한 파일을 따라 치는 상태. */
export interface Practice {
  done: boolean;
  /** 아직 칠 곳의 문서 위치. 완료면 비어 있다. */
  spots: number[];
  /** 빨강으로 칠할 문서 범위. 완료면 비어 있다. */
  red: Range[];
  /** 아직 칠 곳의 정답 범위(findUntypedRanges). 완료면 비어 있다. */
  pending: Range[];
}

/** session 폴더를 import 하지 않도록 Alignment 에서 쓰는 필드만 적는다. */
interface PracticeInput {
  documentText: string;
  target: string;
  operations: Operation[];
  documentComments: Range[];
  targetComments: Range[];
}

const practiceByInput = new WeakMap<PracticeInput, Practice>();

/**
 * 주석만 다른 조각은 칠 곳과 빨강과 남은 정답 범위에서 뺀다. 완료가 아닌데 그렇게 빼고 칠 곳이 남지 않으면 주석 조각도 넣는다.
 * 칠 곳인 delete 가 통째로 주석 구역 안이면 그 delete 는 빨강으로 칠한다.
 * 같은 alignment 객체로 다시 부르면 계산해 둔 결과를 돌려준다.
 */
export function judgePractice(alignment: PracticeInput): Practice {
  let practice = practiceByInput.get(alignment);
  if (!practice) {
    practice = computePractice(alignment);
    practiceByInput.set(alignment, practice);
  }
  return practice;
}

function computePractice(alignment: PracticeInput): Practice {
  const {documentText, target, operations, documentComments, targetComments} =
    alignment;
  if (isSameCode(documentText, target, documentComments, targetComments)) {
    return {done: true, spots: [], red: [], pending: []};
  }
  const optional = buildCommentOnlyEdit(
    documentText,
    target,
    documentComments,
    targetComments
  );
  const relaxed = findSpots(documentText, operations, optional);
  if (relaxed.length === 0) {
    return {
      done: false,
      spots: findSpots(documentText, operations),
      red: listDeleteRanges(operations),
      pending: findUntypedRanges(documentText, operations),
    };
  }
  return {
    done: false,
    spots: relaxed,
    red: findVisibleDeletes(
      operations,
      findCommentZones(documentText, documentComments),
      optional
    ),
    pending: findUntypedRanges(documentText, operations, optional),
  };
}

function findVisibleDeletes(
  operations: Operation[],
  zones: Range[],
  optional: OptionalEdit
): Range[] {
  const result: Range[] = [];
  let targetOffset = 0;
  for (const operation of operations) {
    if (operation.kind === 'equal') {
      targetOffset += operation.end - operation.start;
    } else if (operation.kind === 'insert') {
      targetOffset += operation.text.length;
    } else {
      const range: Range = [operation.start, operation.end];
      const outside = subtractComments([range], zones);
      result.push(
        ...(outside.length === 0 && !optional(operation, targetOffset)
          ? [range]
          : outside)
      );
    }
  }
  return result;
}
