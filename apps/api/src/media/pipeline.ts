import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { env } from '../lib/env';
import { ffprobe, run, type ProbeResult } from './ffmpeg';
import { transcriber } from './transcription';

export interface Rendition {
  name: string;
  height: number;
  videoKbps: number;
  audioKbps: number;
}

export const LADDER: Rendition[] = [
  { name: '360p', height: 360, videoKbps: 800, audioKbps: 96 },
  { name: '540p', height: 540, videoKbps: 1600, audioKbps: 128 },
  { name: '720p', height: 720, videoKbps: 2800, audioKbps: 128 },
  { name: '1080p', height: 1080, videoKbps: 5000, audioKbps: 160 },
];

/** Renditions at or below the source height; always at least one (capped at source height). */
export function pickRenditions(sourceHeight: number): Rendition[] {
  const fits = LADDER.filter((r) => r.height <= sourceHeight);
  if (fits.length) return fits;
  const even = Math.max(2, sourceHeight - (sourceHeight % 2));
  return [{ ...LADDER[0]!, name: `${even}p`, height: even }];
}

export interface SpriteInfo {
  intervalSec: number;
  columns: number;
  tileWidth: number;
  tileHeight: number;
  count: number;
}

export function spritePlan(durationSec: number, width: number, height: number): SpriteInfo {
  const maxTiles = 100;
  const intervalSec = Math.max(1, Math.ceil(durationSec / maxTiles));
  const count = Math.max(1, Math.ceil(durationSec / intervalSec));
  const tileWidth = 160;
  const tileHeight = Math.max(2, Math.round((tileWidth * height) / width / 2) * 2);
  return { intervalSec, columns: 10, tileWidth, tileHeight, count };
}

function vttTime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

export function spriteVtt(
  plan: SpriteInfo,
  durationSec: number,
  spriteFile = 'sprite.jpg',
): string {
  const lines = ['WEBVTT', ''];
  for (let i = 0; i < plan.count; i++) {
    const start = i * plan.intervalSec;
    const end = Math.min(durationSec, start + plan.intervalSec);
    const x = (i % plan.columns) * plan.tileWidth;
    const y = Math.floor(i / plan.columns) * plan.tileHeight;
    lines.push(
      `${vttTime(start)} --> ${vttTime(end)}`,
      `${spriteFile}#xywh=${x},${y},${plan.tileWidth},${plan.tileHeight}`,
      '',
    );
  }
  return lines.join('\n');
}

export interface PipelineOutput {
  probe: ProbeResult;
  dir: string;
  files: string[]; // relative paths inside dir
  manifest: string;
  thumbnail: string;
  sprite: string;
  captions: { lang: string; label: string; url: string; kind: 'captions' | 'subtitles' }[];
}

const LANG_LABELS: Record<string, string> = {
  eng: 'English',
  en: 'English',
  spa: 'Español',
  es: 'Español',
  fra: 'Français',
  fre: 'Français',
  fr: 'Français',
  deu: 'Deutsch',
  ger: 'Deutsch',
  de: 'Deutsch',
  und: 'Captions',
};

/** Probe, transcode to HLS, and generate thumbnail, sprite and caption files. */
export async function runPipeline(input: string): Promise<PipelineOutput> {
  const { FFMPEG_PATH: ffmpeg } = env();
  const probe = await ffprobe(input);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ct-out-'));
  await run('mkdir', ['-p', path.join(dir, 'hls'), path.join(dir, 'captions')]);

  // HLS renditions
  const renditions = pickRenditions(probe.height);
  for (const r of renditions) {
    const out = path.join(dir, 'hls', r.name);
    await run('mkdir', ['-p', out]);
    await run(ffmpeg, [
      '-y',
      '-v',
      'error',
      '-i',
      input,
      '-map',
      '0:v:0',
      ...(probe.hasAudio ? ['-map', '0:a:0?'] : []),
      '-vf',
      `scale=-2:${r.height}`,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-profile:v',
      'main',
      '-pix_fmt',
      'yuv420p',
      '-b:v',
      `${r.videoKbps}k`,
      '-maxrate',
      `${Math.round(r.videoKbps * 1.07)}k`,
      '-bufsize',
      `${r.videoKbps * 2}k`,
      // keyframe every 2s for clean 4s segments
      '-force_key_frames',
      'expr:gte(t,n_forced*2)',
      '-sc_threshold',
      '0',
      ...(probe.hasAudio ? ['-c:a', 'aac', '-b:a', `${r.audioKbps}k`, '-ac', '2'] : ['-an']),
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      path.join(out, 'seg_%04d.ts'),
      path.join(out, 'index.m3u8'),
    ]);
  }
  const master = ['#EXTM3U', '#EXT-X-VERSION:3'];
  for (const r of renditions) {
    const w = Math.round((probe.width * r.height) / probe.height / 2) * 2;
    const bw = (r.videoKbps + (probe.hasAudio ? r.audioKbps : 0)) * 1000;
    master.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bw},RESOLUTION=${w}x${r.height}`,
      `${r.name}/index.m3u8`,
    );
  }
  await writeFile(path.join(dir, 'hls', 'master.m3u8'), master.join('\n') + '\n');

  // Thumbnail
  const at = Math.min(Math.max(probe.durationSec * 0.1, 0), Math.max(probe.durationSec - 0.1, 0));
  await run(ffmpeg, [
    '-y',
    '-v',
    'error',
    '-ss',
    at.toFixed(2),
    '-i',
    input,
    '-frames:v',
    '1',
    '-vf',
    'scale=640:-2',
    '-q:v',
    '3',
    path.join(dir, 'thumb.jpg'),
  ]);

  // Sprite sheet + VTT for scrub previews
  const plan = spritePlan(probe.durationSec, probe.width, probe.height);
  const rows = Math.ceil(plan.count / plan.columns);
  await run(ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-vf',
    `fps=1/${plan.intervalSec},scale=${plan.tileWidth}:${plan.tileHeight},tile=${plan.columns}x${rows}`,
    '-frames:v',
    '1',
    '-q:v',
    '5',
    path.join(dir, 'sprite.jpg'),
  ]);
  await writeFile(path.join(dir, 'sprite.vtt'), spriteVtt(plan, probe.durationSec));

  // Captions: embedded subtitle tracks, else the transcription provider
  const captions: PipelineOutput['captions'] = [];
  for (const sub of probe.subtitles) {
    const rel = `captions/${sub.lang}-${sub.index}.vtt`;
    try {
      await run(ffmpeg, [
        '-y',
        '-v',
        'error',
        '-i',
        input,
        '-map',
        `0:${sub.index}`,
        '-c:s',
        'webvtt',
        path.join(dir, rel),
      ]);
      captions.push({
        lang: sub.lang,
        label: LANG_LABELS[sub.lang] ?? sub.lang,
        url: rel,
        kind: 'subtitles',
      });
    } catch {
      // image-based subtitles (PGS/VOBSUB) can't convert to WebVTT; skip them
    }
  }
  if (captions.length === 0 && probe.hasAudio) {
    const result = await transcriber().transcribe(input, {});
    if (result) {
      const rel = `captions/${result.lang}-auto.vtt`;
      await writeFile(path.join(dir, rel), result.vtt);
      captions.push({
        lang: result.lang,
        label: `${LANG_LABELS[result.lang] ?? result.lang} (auto)`,
        url: rel,
        kind: 'captions',
      });
    }
  }

  return {
    probe,
    dir,
    files: await listFiles(dir),
    manifest: 'hls/master.m3u8',
    thumbnail: 'thumb.jpg',
    sprite: 'sprite.vtt',
    captions,
  };
}

async function listFiles(root: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(root, p)));
    else out.push(p);
  }
  return out;
}
