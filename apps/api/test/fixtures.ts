import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(__dirname, '.fixtures');

/** A 3-second 320x240 clip with a sine-wave audio track and an English subtitle track. */
export function sampleVideo(): string {
  const file = path.join(DIR, 'sample.mp4');
  if (existsSync(file)) return file;
  mkdirSync(DIR, { recursive: true });
  const srt = path.join(DIR, 'sample.srt');
  execFileSync('sh', [
    '-c',
    `printf '1\\n00:00:00,000 --> 00:00:02,000\\nHello there\\n' > ${srt}`,
  ]);
  execFileSync('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=320x240:rate=24:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=3',
    '-i',
    srt,
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '2:s',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-c:s',
    'mov_text',
    '-metadata:s:s:0',
    'language=eng',
    file,
  ]);
  return file;
}
