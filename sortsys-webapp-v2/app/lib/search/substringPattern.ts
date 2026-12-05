import { simpleLowercase } from "./simpleLowercase";

const many = Symbol("zero or more characters");
const one = Symbol("one character");

export function substringPattern(term: string | null | undefined) {
  if (!term?.trim()) return null;

  if (!/[%_\\]/.test(term)) {
    const needle = simpleLowercase(term);

    return (text: string) => simpleLowercase(text).includes(needle);
  }

  // A trailing backslash in the input quotes the final added '%'.
  const pattern = Array.from(simpleLowercase(`%${term}%`));
  const tokens: (string | typeof one | typeof many)[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "%") {
      if (tokens.at(-1) !== many) tokens.push(many);
    } else if (char === "_") {
      tokens.push(one);
    } else {
      tokens.push(char === "\\" ? pattern[++index] : char);
    }
  }

  return (text: string) => {
    const chars = Array.from(simpleLowercase(text));
    let charIndex = 0;
    let tokenIndex = 0;
    let star = -1;
    let starEnd = 0;

    // Only the latest '%' needs another attempt, regardless of how many
    // wildcards the pattern contains.
    while (charIndex < chars.length) {
      const token = tokens[tokenIndex];
      if (token === many) {
        if (tokenIndex === tokens.length - 1) return true;

        star = tokenIndex++;
        starEnd = charIndex;
      } else if (token === one || token === chars[charIndex]) {
        charIndex++;
        tokenIndex++;
      } else if (star !== -1) {
        charIndex = ++starEnd;
        tokenIndex = star + 1;
      } else {
        return false;
      }
    }

    return (
      tokenIndex === tokens.length ||
      (tokens[tokenIndex] === many && tokenIndex === tokens.length - 1)
    );
  };
}
