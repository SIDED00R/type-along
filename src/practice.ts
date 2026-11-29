import { deleteRanges, Op, OptionalEdit, spots } from './aligner';
import type { Alignment } from './session';
import { commentOnlyEdit, commentZones, outsideComments, sameCode } from './skipComments';

type Range = [number, number];

/** 한 파일을 따라 치는 상태. */
export interface Practice {
	done: boolean;
	/** 아직 칠 곳의 문서 위치. 완료면 비어 있다. */
	spots: number[];
	/** 빨강으로 칠할 문서 범위. 완료면 비어 있다. */
	red: Range[];
}

/**
 * 주석만 다른 조각은 칠 곳과 빨강에서 뺀다. 완료가 아닌데 그렇게 빼고 칠 곳이 남지 않으면 주석 조각도 칠 곳과 빨강에 넣는다.
 * 칠 곳인 delete 가 통째로 주석 구역 안이면 그 delete 는 빨강으로 칠한다.
 */
export function practiceOf(
	alignment: Pick<Alignment, 'doc' | 'target' | 'ops' | 'docComments' | 'targetComments'>,
): Practice {
	const { doc, target, ops, docComments, targetComments } = alignment;
	if (sameCode(doc, target, docComments, targetComments)) {
		return { done: true, spots: [], red: [] };
	}
	const optional = commentOnlyEdit(doc, target, docComments, targetComments);
	const relaxed = spots(doc, ops, optional);
	if (relaxed.length === 0) {
		return { done: false, spots: spots(doc, ops), red: deleteRanges(ops) };
	}
	return { done: false, spots: relaxed, red: visibleDeletes(ops, commentZones(doc, docComments), optional) };
}

function visibleDeletes(ops: Op[], zones: Range[], optional: OptionalEdit): Range[] {
	const result: Range[] = [];
	let targetOffset = 0;
	for (const op of ops) {
		if (op.kind === 'equal') {
			targetOffset += op.end - op.start;
		} else if (op.kind === 'insert') {
			targetOffset += op.text.length;
		} else {
			const range: Range = [op.start, op.end];
			const outside = outsideComments([range], zones);
			result.push(...(outside.length === 0 && !optional(op, targetOffset) ? [range] : outside));
		}
	}
	return result;
}
