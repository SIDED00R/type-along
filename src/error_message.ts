/** 잡은 값의 오류 문구. Error 가 아닌 값이 던져지면 문자열로 바꾼다. */
export function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
