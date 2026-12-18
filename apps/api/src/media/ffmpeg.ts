import { spawn } from 'node:child_process';
import { env } from '../lib/env';

export function run(
  cmd: string,
  args: string[],
  timeoutMs = 60 * 60_000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(new Error(`${cmd} exited with ${code}: ${stderr.split('\n').slice(-5).join('\n')}`));
    });
  });
}

export interface ProbeResult {
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  formatName: string;
  subtitles: { index: number; lang: string; codec: string }[];
}

export async function ffprobe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(env().FFPROBE_PATH, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    file,
  ]);
  const data = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: {
      index: number;
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
      duration?: string;
      tags?: { language?: string };
      disposition?: { attached_pic?: number };
    }[];
  };
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new Error('File has no video stream');
  const durationSec = Number(data.format?.duration ?? video.duration ?? 0);
  if (!(durationSec > 0)) throw new Error('Could not determine video duration');
  return {
    durationSec,
    width: video.width,
    height: video.height,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    formatName: data.format?.format_name ?? '',
    subtitles: streams
      .filter((s) => s.codec_type === 'subtitle')
      .map((s) => ({ index: s.index, lang: s.tags?.language ?? 'und', codec: s.codec_name })),
  };
}
