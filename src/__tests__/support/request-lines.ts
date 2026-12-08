const REQUEST_LINE = /^\{"type":"request","env":"([^"]*)","method":"([^"]*)","route":"([^"]*)","status":(\d+),/;

/**
 * The request log lines among the captured console lines, each reduced to
 * `env method route status` (the duration varies from run to run).
 */
export function requestLines(logged: readonly string[]): string[] {
  return logged.flatMap((line) => {
    const match: RegExpExecArray | null = REQUEST_LINE.exec(line);

    return match === null ? [] : [match.slice(1, 5).join(' ')];
  });
}
