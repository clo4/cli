/** Small shared helpers for shell generation and callback formatting. */
export function completionName(name: string, shell: string): string {
  const encoded = Array.from(name, (char) =>
    /^[A-Za-z0-9]$/.test(char) ? char : `_${char.codePointAt(0)!.toString(16)}_`,
  ).join("");
  return `__${encoded}_completion_${shell}`;
}

/**
 * Single-quote a string for PowerShell. A quote is written twice, and
 * PowerShell reads the curly single quotes as quotes too.
 */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
}

/**
 * Quote a string for Nushell. A single-quoted string has no escapes, so a name
 * with a quote in it is written as a double-quoted string instead.
 */
export function nuQuote(value: string): string {
  if (!value.includes("'")) {
    return `'${value}'`;
  }
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Whether `value` starts with `word`, ignoring case. */
export function startsWithAnyCase(value: string, word: string): boolean {
  return value.slice(0, word.length).toLowerCase() === word.toLowerCase();
}
