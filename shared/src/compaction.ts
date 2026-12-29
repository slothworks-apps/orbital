/** Whether a message is the user's `/compact`, alone or with instructions after it. */
export function isCompactCommand(text: string): boolean {
  return /^\/compact(\s|$)/.test(text.trim());
}
