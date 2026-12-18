import { describe, expect, it } from 'vitest';
import { claimPath, mediaFileName } from './mediaFileName';

const name = (filename: string, extension = 'jpg', title?: string) =>
  mediaFileName({ messageIndex: 12, filename, extension, title });

describe('mediaFileName', () => {
  it.each([
    ['a plain name', 'vacation.jpg', 'jpg', '12_vacation.jpg'],
    ['the extension the file really has', 'vacation.png', 'webp', '12_vacation.webp'],
    ['a name with dots', 'backup.tar.gz', 'gz', '12_backup.tar.gz'],
    ['no extension', 'README', 'bin', '12_README.bin'],
    ['spaces and brackets', 'my photo (1).jpg', 'jpg', '12_my_photo_1.jpg'],
    ['characters that break a link', `50% #1 "a" & 'b'?.jpg`, 'jpg', '12_50_1_a_b.jpg'],
    ['a path', '../../etc/passwd', 'bin', '12_etc_passwd.bin'],
    ['a dot that starts no extension', 'Mr. Smith at noon', 'bin', '12_Mr._Smith_at_noon.bin'],
    ['a hidden file', '.gitignore', 'bin', '12_gitignore.bin'],
    ['other alphabets', '夏休み.jpg', 'jpg', '12_夏休み.jpg'],
    ['an accent in two parts', 'café.jpg', 'jpg', '12_café.jpg'],
    ['an extension that is not one', 'Mr. Smith at noon', ' Smith at noon', '12_Mr._Smith_at_noon.bin'],
    ['nothing usable', '???.jpg', 'jpg', '12_file.jpg'],
    ['a reversing character', 'a‮gpj.exe', 'exe', '12_a_gpj.exe'],
  ])('handles %s', (_case, filename, extension, expected) => {
    expect(name(filename, extension)).toBe(expected);
  });

  it('uses an embed title, whole, and the stand in when there is none', () => {
    expect(name('embed_image', 'png', 'Version 2.0 is out!')).toBe('12_Version_2.0_is_out.png');
    expect(name('embed_image', 'png', '   ')).toBe('12_embed_image.png');
    expect(name('embed_image', 'png')).toBe('12_embed_image.png');
  });

  it('keeps long names short enough for every system', () => {
    expect(name(`${'a'.repeat(300)}.jpg`)).toBe(`12_${'a'.repeat(80)}.jpg`);
    const long = name(`${'夏'.repeat(300)}.jpg`);
    expect(new TextEncoder().encode(long).length).toBeLessThan(200);
    expect(long).not.toContain('�');
  });

  it('numbers a path that is taken, capitals or not', () => {
    const taken = new Set<string>();
    expect(claimPath('m/1_image.png', taken)).toBe('m/1_image.png');
    expect(claimPath('m/1_image.png', taken)).toBe('m/1_image-2.png');
    expect(claimPath('m/1_Image.PNG', taken)).toBe('m/1_Image-3.PNG');
    expect(claimPath('m/2_image.png', taken)).toBe('m/2_image.png');
  });
});
