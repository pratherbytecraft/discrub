/**
 * Names for exported media files (2.2.13): the message's place in the
 * export, then the name the file had on Discord, `12_vacation.jpg`.
 */

const MAX_CHARACTERS = 80;
/** Letters outside English take two to four bytes, and Linux stops at 255 for a whole name. */
const MAX_BYTES = 160;

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * Letters and numbers of any language, dot, dash and underscore. The rest
 * turns into an underscore, so the name is allowed on every system and can
 * be a link in the HTML page as it stands.
 */
const safeName = (text: string): string => {
  const characters = [...text.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '_').replace(/_{2,}/g, '_')]
    .slice(0, MAX_CHARACTERS);
  while (byteLength(characters.join('')) > MAX_BYTES) characters.pop();
  return characters.join('').replace(/^[._-]+|[._-]+$/g, '');
};

/** The name without its extension; a title has none to take off. */
const withoutExtension = (filename: string): string => filename.replace(/(?<=.)\.[a-z0-9]{1,10}$/i, '');

export interface MediaFileNameParts {
  messageIndex: number;
  /** The attachment's file name. */
  filename: string;
  /** The embed's title, used in place of the file name. */
  title?: string;
  extension: string;
}

export const mediaFileName = ({ messageIndex, filename, title, extension }: MediaFileNameParts): string => {
  const name = safeName(title ?? '') || safeName(withoutExtension(filename)) || 'file';
  return `${messageIndex}_${name}.${/^[a-z0-9]{1,10}$/i.test(extension) ? extension : 'bin'}`;
};

/**
 * The path, or the same path with `-2`, `-3` and so on when it is taken.
 * Capitals do not make a path different, Windows and macOS see one file.
 */
export const claimPath = (path: string, taken: Set<string>): string => {
  const dot = path.lastIndexOf('.');
  let free = path;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${path.slice(0, dot)}-${n}${path.slice(dot)}`;
  taken.add(free.toLowerCase());
  return free;
};
