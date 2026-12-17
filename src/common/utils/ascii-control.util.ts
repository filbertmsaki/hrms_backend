function isAsciiControl(character: string) {
  const code = character.charCodeAt(0);
  return code < 32 || code === 127;
}

export function containsAsciiControl(value: string) {
  return Array.from(value).some(isAsciiControl);
}

export function replaceAsciiControls(value: string) {
  return Array.from(value, (character) =>
    isAsciiControl(character) ? ' ' : character,
  ).join('');
}
